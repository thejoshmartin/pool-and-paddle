/**
 * Podcast episode-number parsing — no network. Run: node scripts/verify-podcast-parse.mjs
 * Regression: titles that START with a digit ("5 Things…", "2026 STR Predictions…") were read as that episode number,
 * so "5 Things I'd Never Put in My Airbnb (Episode 577)" became episode 5, was dropped as a duplicate, and never reached the library.
 */
import assert from 'node:assert/strict';
import { parseEpNumber, cleanTitle } from '../src/lib/episode-parse.js';

let passed = 0;
const ok = (name) => { passed += 1; console.log(`  ✓ ${name}`); };

console.log('parseEpNumber():');
assert.equal(parseEpNumber("5 Things I'd Never Put in My Airbnb: Even If We Lose Money (Episode 577)"), 577);
assert.equal(parseEpNumber('2026 STR Predictions: What Hosts Need to Know Before the New Year (Episode 521)'), 521);
assert.equal(parseEpNumber('6 Ways to Never Get Guest Complaints and Earn 5 Stars (Episode 574)'), 574);
ok('"(Episode N)" wins over a leading number in the title');
assert.equal(parseEpNumber('1. Considering What to Invest When Starting an Airbnb'), 1);
assert.equal(parseEpNumber('12: Pricing Your Listing'), 12);
assert.equal(parseEpNumber('Superhost Is Dead, Do This Instead (Episode 575)'), 575);
ok('old "N. Title" / "N: Title" prefixes and plain "(Episode N)" suffixes still parse');
assert.equal(parseEpNumber('5 Simple Things We Wish We Knew When We Started Hosting on Airbnb'), null);
assert.equal(parseEpNumber('7 Essential Apps for Managing Your Airbnb Property'), null);
assert.equal(parseEpNumber('2026 STR Predictions'), null);
assert.equal(parseEpNumber(''), null);
assert.equal(parseEpNumber(undefined), null);
ok('a title that merely starts with a number is NOT an episode number (unnumbered stays unnumbered)');

console.log('cleanTitle():');
assert.equal(cleanTitle('Superhost Is Dead, Do This Instead (Episode 575)'), 'Superhost Is Dead, Do This Instead');
assert.equal(cleanTitle('1. Considering What to Invest'), 'Considering What to Invest');
assert.equal(cleanTitle("5 Things I'd Never Put in My Airbnb (Episode 577)"), "5 Things I'd Never Put in My Airbnb");
assert.equal(cleanTitle('2026 STR Predictions (Episode 521)'), '2026 STR Predictions');
ok('numbers that belong to the title are kept; only the episode marker is removed');

console.log(`\n${passed} podcast-parse checks passed`);
