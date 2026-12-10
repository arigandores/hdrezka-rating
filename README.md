# hdrezka-rating
Tampermonkey script that shows ratings on HDrezka posters and highlights what is worth watching
(films, series, cartoons and anime alike).

## How a title is scored

For every card the script loads `quick_content.php` and takes every rating it offers: the site's own
rating (HD), IMDb, and Kinopoisk / World Art when present, each with its vote count.

- Each source gets a confidence `w * votes / (votes + m)`: near zero with few votes, close to `w` with many.
- The final score is the confidence-weighted average plus a prior of 6.5 (Bayesian smoothing, like the
  IMDb Top 250). A 10 from 2 votes stays near 6.5; an 8.5 from a million votes stays 8.5.
- HD ratings run ~0.3 above IMDb on average and are noisier, so they get an offset and a lower weight.
  Kinopoisk sometimes rates kids' and fandom titles very high, so it gets a lower weight and cannot
  make a title a 💎 on its own.

## Tiers

| Tier | Rule | Look |
|---|---|---|
| 🏆 Top | score ≥ 7.75, at least two sources with many votes, each ≥ 7.3 | gold frame, big gold badge, gold title |
| Good | enough data, score ≥ 7.0 | green frame and badge |
| 💎 Worth a look | little data, but high ratings and nothing that contradicts them | violet frame and badge |
| Neutral | not enough data, or an average score | unchanged |
| Dim | enough data, score < 6.8 | dimmed and desaturated; hover restores |

The badge shows the final score and the vote count of the biggest source, e.g. `🏆 8.6 · 3.3M`
(for 💎 the score is the average of the sources, which is what earned it; for neutral cards it is
prefixed with `~`, since there is little data). Under the title there is a line with the source ratings
(`HD 8.3 (1.7K) · IMDb 8.7 (169)`), and hovering a card shows the tier and the breakdown.
All thresholds live in `CONFIG` at the top of `rating.js`.

## Muted countries

Films and series from the countries in `CONFIG.mutedCountries` (India, Turkey, Thailand, the Philippines,
Indonesia, Pakistan, Iran, Egypt by default) are always dimmed and never highlighted, whatever their score:
IMDb ratings there are often inflated by mass voting inside the country. The country is read from the card's
`2026, Индия, Триллеры` line, so this costs no extra requests; their ratings are fetched last and still
shown on hover. Edit the list to taste.

## Being gentle with the site

Requests go one at a time with a 300 ms pause (a burst of requests gets the IP blocked with a 403).
Results are cached in `localStorage` for 3 days (empty answers are not cached), cached cards are drawn
instantly, retries on 503/429 are capped, and every request stops once the site answers 403.

## Tests

`node --test` checks the tiers against real titles collected from the site (`test/fixtures.js`),
with and without Kinopoisk data. The thresholds were tuned on the same sample, so this is a regression
check rather than an independent validation.

`test/harness.html` renders the real `rating.js` on fake catalog cards with a stubbed `fetch`, without
touching the site: run `python -m http.server 8000 --bind 127.0.0.1` in the repo root and open
`http://127.0.0.1:8000/test/harness.html`.

Old look (v1.0.0):
![image](https://user-images.githubusercontent.com/74600980/234120052-2fd90f62-488e-4d3d-a825-d0449a831a47.png)
