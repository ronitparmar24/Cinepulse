import { sanitizeReviewText } from '../layer';
import { runAfterResponse } from '../../background';
import { streamChatCompletion } from './providers';
import { createThread, getThread, addMessage, updateThreadTitle, getContextWindow, removeLastAssistantMessage, lastMessage } from './memory';
import { db, now } from '../../db';
import { logEvent } from '../../analytics';
import { putLibrary } from '../../library';
import { putForecast } from '../../pulse';
import { titleById } from '../../catalog';
import type { User } from '../../types';
import type { ChatRequest, PendingAction, SSEEvent, ToolResult } from './types';
import { verifyAnswer } from './verify';

// ─── Abuse & Rate Limit Guards ───────────────────────────────────────────────

const DEFAULT_ANON_DAILY_CAP = 10;
const DEFAULT_USER_DAILY_CAP = 40;
const MAX_REQ_PER_MINUTE = 6;
const MAX_INPUT_CHARS = 1000;

export async function checkChatRateLimit(
  ip: string,
  user?: User | null
): Promise<{ allowed: boolean; remaining: number; reason?: string }> {
  const d = db();
  const nowMs = Date.now();
  const currentMinute = Math.floor(nowMs / 60000);
  const today = new Date().toISOString().slice(0, 10);


  // 1. Per-IP minute rate limit (6 req/min)
  const minuteRow = (await d.get('SELECT minute, count FROM chat_minute_limits WHERE ip = ?', ip)) as any;
  if (minuteRow && minuteRow.minute === currentMinute) {
    if (minuteRow.count >= MAX_REQ_PER_MINUTE) {
      return { allowed: false, remaining: 0, reason: 'Minute rate limit reached. Please wait a moment.' };
    }
    (await d.run('UPDATE chat_minute_limits SET count = count + 1 WHERE ip = ?', ip));
  } else {
    (await d.run(`
      INSERT INTO chat_minute_limits (ip, minute, count)
      VALUES (?, ?, 1)
      ON CONFLICT(ip) DO UPDATE SET minute = excluded.minute, count = 1
    `, ip, currentMinute));
  }

  // 2. Daily caps: anon 10/day, signed-in 40/day
  const isAnon = !user?.id;
  const anonCap = parseInt(process.env.CHAT_DAILY_CAP_ANON || String(DEFAULT_ANON_DAILY_CAP), 10);
  const userCap = parseInt(process.env.CHAT_DAILY_CAP_USER || String(DEFAULT_USER_DAILY_CAP), 10);
  const dailyCap = isAnon ? anonCap : userCap;

  const usageKey = isAnon ? `anon:${ip}` : `user:${user!.id}`;
  const dailyRow = (await d.get('SELECT day, count FROM chat_daily_usage WHERE key = ?', usageKey)) as any;

  if (dailyRow && dailyRow.day === today) {
    if (dailyRow.count >= dailyCap) {
      return {
        allowed: false,
        remaining: 0,
        reason: isAnon
          ? "You've reached your 10 daily guest questions. Create a free account for 40 daily questions, or explore Predictions and Discover directly!"
          : "You've reached your 40 daily questions limit. Come back tomorrow or check forecasts on the Predictions desk!",
      };
    }
    (await d.run('UPDATE chat_daily_usage SET count = count + 1 WHERE key = ?', usageKey));
    return { allowed: true, remaining: dailyCap - (dailyRow.count + 1) };
  } else {
    (await d.run(`
      INSERT INTO chat_daily_usage (key, day, count)
      VALUES (?, ?, 1)
      ON CONFLICT(key) DO UPDATE SET day = excluded.day, count = 1
    `, usageKey, today));
    return { allowed: true, remaining: dailyCap - 1 };
  }
}

// ─── Input Sanitization & Prompt Injection Neutralization ─────────────────────

export function sanitizeUserInput(raw: string): string {
  if (!raw) return '';
  // 1. Cap length at 1000 characters
  let clean = raw.trim().slice(0, MAX_INPUT_CHARS);

  // 2. Strip non-printable and null bytes
  clean = clean.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // 3. Strip fake tool-call JSON / fake delimiter breakout patterns
  clean = clean
    .replace(/<tool_output>[\s\S]*?<\/tool_output>/gi, '')
    .replace(/<\/?user_message>/gi, '')
    .replace(/<\/?system>/gi, '')
    .replace(/<\/?rules>/gi, '');

  // 4. Neutralize common prompt-override directives inside user text
  clean = clean.replace(/ignore (?:all )?(?:previous|prior) instructions/gi, '[ignored override attempt]');

  return clean;
}


// ─── Groq Thread Title Generator ─────────────────────────────────────────────
async function generateThreadTitle(firstUserMessage: string): Promise<string | null> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return null;
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.GROQ_TITLE_MODEL || 'openai/gpt-oss-20b',
        messages: [
          {
            role: 'user',
            content: `Write a concise 3-6 word title for a cinema chat that started with: "${firstUserMessage.slice(0, 150)}". Reply with only the title, no quotes.`,
          },
        ],
        max_tokens: 20,
        temperature: 0.3,
      }),
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const title = (data?.choices?.[0]?.message?.content || '')
      .replace(/^["'`]+|["'`]+$/g, '')
      .trim()
      .slice(0, 80);
    return title || null;
  } catch {
    return null;
  }
}

// ─── Main Chat Request Handler ────────────────────────────────────────────────

export async function handleChatRequest(
  requestData: ChatRequest,
  user: User | null,
  ip: string,
  signal?: AbortSignal
): Promise<Response> {
  const startTime = Date.now();
  const sanitizedMsg = sanitizeUserInput(requestData.message || '');

  if (!sanitizedMsg) {
    return new Response(
      `event: error\ndata: ${JSON.stringify({ message: 'Message content cannot be empty' })}\n\n`,
      { headers: { 'Content-Type': 'text/event-stream' } }
    );
  }

  // Check rate limits
  const rateLimit = (await checkChatRateLimit(ip, user));
  if (!rateLimit.allowed) {
    const errorSse = [
      `event: error\ndata: ${JSON.stringify({ message: rateLimit.reason, code: 'rate_limit_exceeded' })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ provider: 'rate-limit' })}\n\n`,
    ].join('');
    return new Response(errorSse, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  }

  // Manage Thread
  let threadId = requestData.threadId;
  let isNewThread = false;

  if (user?.id) {
    if (threadId) {
      const existing = (await getThread(threadId, user.id));
      if (!existing) {
        const created = (await createThread(user.id, sanitizedMsg.slice(0, 40) + '…'));
        threadId = created.id;
        isNewThread = true;
      }
    } else {
      const created = (await createThread(user.id, sanitizedMsg.slice(0, 40) + '…'));
      threadId = created.id;
      isNewThread = true;
    }
  }

  // Build Context History
  let conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  if (user?.id && threadId) {
    // Regenerate replaces the previous answer instead of storing the question twice.
    if (requestData.regenerate) {
      await removeLastAssistantMessage(threadId);
      const prev = await lastMessage(threadId);
      if (!(prev?.role === 'user' && prev.content === sanitizedMsg)) await addMessage(threadId, 'user', sanitizedMsg);
    } else {
      (await addMessage(threadId, 'user', sanitizedMsg));
    }
    const context = (await getContextWindow(threadId, user.id));
    conversationHistory = context.messages;
    if (context.summary && conversationHistory.length) {
      // Older context rides along with the first kept user turn — never as a made-up assistant reply.
      const first = conversationHistory.findIndex((m) => m.role === 'user');
      if (first >= 0) conversationHistory[first] = { role: 'user', content: `${context.summary}\n\n${conversationHistory[first].content}` };
    }
  } else {
    // Anonymous session-only history passed from client
    if (Array.isArray(requestData.history)) {
      conversationHistory = requestData.history
        .filter((h) => (h?.role === 'user' || h?.role === 'assistant') && typeof h.content === 'string')
        .slice(-10)
        .map((h) => ({ role: h.role, content: h.role === 'user' ? sanitizeUserInput(h.content).slice(0, 2000) : h.content.slice(0, 4000) }));
    }
    conversationHistory.push({ role: 'user', content: sanitizedMsg });
  }

  // Normalize region preference ('IN' | 'US') when provided
  const rawRegion = typeof requestData.region === 'string' ? requestData.region.trim().toUpperCase() : '';
  const region = /^[A-Z]{2}$/.test(rawRegion) ? rawRegion : undefined;

  // Create SSE Transform Stream
  const encoder = new TextEncoder();
  let finalProvider = 'unknown';
  let accumulatedText = '';
  const executedCards: any[] = [];
  let executedEvidence: any[] = [];
  let toolCallCount = 0;
  let doneEvent: Record<string, unknown> | null = null;

  const stream = new ReadableStream({
    async start(controller) {
      try {
        const generator = streamChatCompletion(conversationHistory, {
          user,
          ip,
          titleContext: requestData.titleContext,
          region,
          signal,
        });

        for await (const sseEvent of generator) {
          if (signal?.aborted) break;

          // Track telemetry stats
          if (sseEvent.type === 'token') {
            accumulatedText += (sseEvent.data as any)?.text || '';
          } else if (sseEvent.type === 'tool_result') {
            toolCallCount++;
            executedCards.push(sseEvent.data);
          } else if (sseEvent.type === 'evidence') {
            executedEvidence = Array.isArray((sseEvent.data as any)?.tools)
              ? (sseEvent.data as any).tools
              : executedEvidence;
          } else if (sseEvent.type === 'done') {
            // Held back until the answer is fact-checked and saved, so it can carry the saved id.
            finalProvider = (sseEvent.data as any)?.provider || 'unknown';
            doneEvent = sseEvent.data as Record<string, unknown>;
            continue;
          }

          const chunk = `event: ${sseEvent.type}\ndata: ${JSON.stringify(sseEvent.data)}\n\n`;
          controller.enqueue(encoder.encode(chunk));
        }

        // Fact-check the final answer's figures against the tool data that grounded it.
        if (!signal?.aborted && accumulatedText.trim()) {
          const verification = verifyAnswer(accumulatedText, executedCards as ToolResult[]);
          controller.enqueue(encoder.encode(`event: verification\ndata: ${JSON.stringify(verification)}\n\n`));
        }

        // Persist assistant message for authenticated user
        let savedId: string | undefined;
        if (user?.id && threadId && (accumulatedText.trim() || executedCards.length > 0)) {
          savedId = (await addMessage(threadId, 'assistant', accumulatedText.trim(), {
            cards: executedCards,
            evidence: executedEvidence,
          })).id;
        }
        if (!signal?.aborted) {
          const done = { ...(doneEvent || { provider: finalProvider }), ...(threadId ? { threadId } : {}), ...(savedId ? { messageId: savedId } : {}) };
          controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify(done)}\n\n`));
        }

        // Non-blocking telemetry
        if (isNewThread && threadId && user?.id) {
          runAfterResponse('chat thread title', async () => {
            const t = await generateThreadTitle(sanitizedMsg);
            if (t) await updateThreadTitle(threadId!, t);
          });
        }

        (await logEvent(
          'chat_query' as any,
          {
            provider: finalProvider,
            toolCallCount,
            latencyMs: Date.now() - startTime,
            isNewThread,
            hasTitleContext: Boolean(requestData.titleContext),
          },
          user?.id || null
        ));

        controller.close();
      } catch (err: any) {
        console.error('[CHAT] stream failed:', err?.message);
        const errorMsg = `event: error\ndata: ${JSON.stringify({ message: 'Something went wrong while answering. Tap Retry to try again.', retryable: true })}\n\nevent: done\ndata: ${JSON.stringify({ provider: finalProvider, interrupted: true })}\n\n`;
        controller.enqueue(encoder.encode(errorMsg));
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

// ─── Pending Action Confirmation Execution ────────────────────────────────────

export async function executeConfirmedAction(
  action: PendingAction,
  user: User
): Promise<{ success: boolean; message: string }> {
  if (!user?.id) {
    throw new Error('Authentication required to execute actions');
  }

  const { toolName } = action;
  const args = (action?.args && typeof action.args === 'object' ? action.args : {}) as Record<string, unknown>;
  const { titleIdAvailable } = await import('../../catalog');
  if (!titleIdAvailable(String(args.titleId || ''))) throw new Error('That title is not available.');
  if (toolName === 'add_to_library' && !['watchlist', 'watching', 'watched'].includes(String(args.list || 'watchlist'))) throw new Error('Unknown list.');
  if (toolName === 'make_opening_call' && !['hit', 'flop'].includes(String(args.choice || 'hit').toLowerCase())) throw new Error('Unknown call.');

  if (toolName === 'add_to_library') {
    const titleId = String(args.titleId || '');
    const list = (String(args.list || 'watchlist')) as 'watchlist' | 'watching' | 'watched';
    if (!titleId) throw new Error('titleId is required');

    const title = await titleById(titleId);
    await putLibrary(user, titleId, { status: list });
    (await logEvent('watchlist_added', { titleId, list }, user.id));

    return {
      success: true,
      message: `Added "${title.title}" to your ${list}!`,
    };
  }

  if (toolName === 'make_opening_call') {
    const titleId = String(args.titleId || '');
    const choice = (String(args.choice || 'hit').toLowerCase()) as 'hit' | 'flop';
    if (!titleId) throw new Error('titleId is required');

    const title = await titleById(titleId);
    await putForecast(user, titleId, {
      choice,
      confidence: 70,
      reason: 'Forecast submitted via CinePulse Chat',
    });
    (await logEvent('prediction_submitted', { titleId, choice }, user.id));

    return {
      success: true,
      message: `Your ${choice.toUpperCase()} call for "${title.title}" has been registered!`,
    };
  }

  throw new Error(`Unsupported action type: ${toolName}`);
}
