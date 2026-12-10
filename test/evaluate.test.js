// Проверка уровней на реальных тайтлах: node --test
const test = require('node:test');
const assert = require('node:assert');
const { evaluate, mutedCountry } = require('../rating.js');
const fixtures = require('./fixtures.js');

for (const c of fixtures) {
    // quick_content может не отдавать Кинопоиск, поэтому проверяем оба варианта.
    const variants = c.kp ? [['с КП', c.kp], ['без КП', undefined]] : [['', undefined]];
    for (const [label, kp] of variants) {
        test(`${c.title} ${label}`.trim(), () => {
            const r = evaluate({ site: c.site, imdb: c.imdb, kp });
            const info = `уровень ${r.tier}, оценка ${r.score?.toFixed(2)}, данные ${r.evidence.toFixed(2)}`;
            if (c.expect) assert.strictEqual(r.tier, c.expect, info);
            else assert.ok(!c.notIn.includes(r.tier), info);
        });
    }
}

test('mutedCountry: страна из строки карточки', () => {
    assert.strictEqual(mutedCountry('2026, Индия, Мелодрамы'), 'Индия');
    assert.strictEqual(mutedCountry('2026 - ..., Таиланд, Ужасы'), 'Таиланд');
    assert.strictEqual(mutedCountry('2026, Индонезия, Ужасы'), 'Индонезия');
    assert.strictEqual(mutedCountry('2026, США, Драмы'), null);
    assert.strictEqual(mutedCountry('2026 - ..., Корея Южная, Драмы'), null);
    assert.strictEqual(mutedCountry('2026, Япония, Драмы'), null);
    assert.strictEqual(mutedCountry(''), null);
    assert.strictEqual(mutedCountry(undefined), null);
});
