import test from 'node:test';
import assert from 'node:assert/strict';
import { subjectOf } from '../components/chat/subjectOf';
import type { ChatCard } from '../components/hooks/useChat';

const card = (type: string, data: Record<string, unknown>, name = type): ChatCard => ({ type, name, data } as unknown as ChatCard);

test('chat subject: one film → the details card (with similar-name matches) heads the answer', () => {
  const s = subjectOf([
    card('forecast', { titleId: 'movie-1', title: 'Kabir Singh', poster: 'p.jpg' }),
    card('title', { id: 'movie-1', title: 'Kabir Singh', poster: 'https://image.tmdb.org/t/p/w500/p.jpg', releaseDate: '2019-06-21', runtime: 172, director: 'Sandeep Reddy Vanga', genres: ['Drama', 'Romance'], voteAverage: 6.3, otherMatches: [{ id: 'movie-9', title: 'Kabir', year: '2018', poster: 'k.jpg' }] }, 'get_title_details'),
  ]);
  assert.equal(s?.id, 'movie-1');
  assert.equal(s?.runtime, 172);
  assert.equal(s?.otherMatches?.[0].id, 'movie-9');
});

test('chat subject: none for comparisons or answers about several films; falls back to a forecast card', () => {
  assert.equal(subjectOf([card('compare', { a: {}, b: {} }), card('title', { id: 'movie-1', title: 'A', poster: 'x' })]), null);
  assert.equal(subjectOf([card('title', { id: 'movie-1', title: 'A', poster: 'x' }), card('forecast', { titleId: 'movie-2', title: 'B', poster: 'y' })]), null);
  assert.equal(subjectOf([card('list', { items: [] }, 'search_titles')]), null);
  assert.equal(subjectOf([card('forecast', { titleId: 'movie-3', title: 'C', poster: 'c.jpg', releaseDate: '2027-01-01' })])?.title, 'C');
});
