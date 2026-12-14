import test from 'node:test';
import assert from 'node:assert/strict';
import { trailerMatchesTitle } from '../lib/fetchers/youtube';

test('trailer match: real titles pass, wrong films and sequels fail', () => {
  // Real YouTube titles (checked against YouTube) for films on the trending shelf.
  const ok: Array<[string, string]> = [
    ['Street Fighter | New Trailer (2026 Movie) | Paramount Pictures', 'Street Fighter'],
    ['Dune: Part Three | Final Trailer | Warner Bros.', 'Dune: Part Three'],
    ['JUMANJI: OPEN WORLD - New Trailer (4K) | Sony Pictures Entertainment', 'Jumanji: Open World'],
    ["Harry Potter and the Philosopher's Stone | Official Teaser Trailer | HBO Max", 'Harry Potter'],
    ['The Beekeeper 2 | Official Teaser Trailer | Amazon MGM Studios', 'The Beekeeper 2'],
    ['The Angry Birds Movie 3 | Official Trailer 2 (2026 Movie) | Paramount Pictures', 'The Angry Birds Movie 3'],
    ['Off Campus S1 - Official Trailer | Prime Video', 'Off Campus'],
    ['Pushpa 2 - The Rule Trailer (Hindi) | Allu Arjun', 'Pushpa 2: The Rule'],
    ['Deadpool & Wolverine | Official Trailer | In Theaters July 26', 'Deadpool & Wolverine'],
    ['RAMAYANA: RISE OF A LEGEND - NEW TRAILER', 'Ramayana: Part 1'],
    ['WERWULF - Official Trailer 2 [HD] - Only In Theaters This Christmas', 'Werwulf'],
  ];
  for (const [video, film] of ok) assert.equal(trailerMatchesTitle(video, film), true, `${film} ← ${video}`);
  // The mismatches that were on the shelf, plus sequel confusion.
  const bad: Array<[string, string]> = [
    ['Clayface | Official Trailer | DC', 'Avengers: Doomsday'],
    ['Swans - Newly Sentient Being | SWANS', 'Ramayana: Part 1'],
    ["Keynote (Google I/O '18)", 'The Penguin'],
    ['JOJO RABBIT | Official Trailer [HD] | FOX Searchlight', 'Clayface'],
    ['Dune: Part Two | Official Trailer', 'Dune: Part Three'],
    ['Avengers: Endgame - Official Trailer', 'Avengers: Doomsday'],
    ['The Beekeeper 3 | Official Trailer', 'The Beekeeper 2'],
  ];
  for (const [video, film] of bad) assert.equal(trailerMatchesTitle(video, film), false, `${film} ← ${video}`);
});
