// ==UserScript==
// @name         HDrezka rating
// @author       H1pp0
// @description  Показывает рейтинг на постере и подсвечивает то, что стоит посмотреть.
// @version      2.1.0
// @match        *://*.kinopub.me/*
// @match        *://*.tvhdrezka.com/*
// @match        *://*.hdrezka.com/*
// @match        *://*.rezka.ag/*
// @match        *://*.nukinopoisk.com/*
// @match        *://*.bestkinopoisk.com/*
// @match        *://*.aghdrezka.com/*
// @icon         http://kinopub.me/templates/hdrezka/images/favicon.ico
// @grant        none
// ==/UserScript==

'use strict';

// ---------------------------------------------------------------------------
// Оценка
//
// Каждый источник (рейтинг резки, IMDb, Кинопоиск, World Art) даёт оценку и
// число голосов. Доверие к источнику = w * v / (v + m): при малом числе голосов
// оно около нуля, при большом стремится к w. Итоговая оценка — среднее оценок
// с весами доверия плюс априорная оценка PRIOR с весом PRIOR_WEIGHT
// (байесовское сглаживание, как в IMDb Top 250). Чем меньше голосов, тем ближе
// итог к PRIOR, поэтому 10 из 2 голосов не обгонит 8.5 из миллиона.
// ---------------------------------------------------------------------------

// m — сколько голосов нужно источнику для половины доверия, w — максимальный вес,
// solid — с какого числа голосов источник считается «весомым», offset — поправка
// систематического сдвига, standalone — может ли источник один обосновать «💎».
// Параметры подобраны на выборке из 213 тайтлов, см. test/fixtures.js.
const CONFIG = {
    sources: {
        // Зрители резки в среднем ставят на ~0.3 выше IMDb, и их оценки шумнее.
        site: { label: 'HD', m: 500, w: 0.5, solid: 300, offset: -0.3, standalone: true },
        imdb: { label: 'IMDb', m: 3000, w: 1, solid: 1000, offset: 0, standalone: true },
        // У Кинопоиска бывают сильно завышенные оценки детскому и фанатскому контенту.
        kp: { label: 'КП', m: 10000, w: 0.6, solid: 1000, offset: 0, standalone: false },
        wa: { label: 'WA', m: 200, w: 0.5, solid: 100, offset: 0, standalone: true },
    },
    prior: 6.5,
    priorWeight: 0.5,

    // Сколько суммарного доверия нужно, чтобы считать данных достаточно.
    enoughEvidence: 0.6,
    // Меньше этого — данных нет вовсе, карточку не трогаем.
    minEvidence: 0.1,

    top: { score: 7.75, sourceMin: 7.3, solidSources: 2 },
    good: { score: 7.0 },
    // «💎»: данных мало, но средняя оценка высокая, хотя бы один самостоятельный
    // источник её подтверждает (support) и ни один заметный (conf >= noticeable)
    // ей не противоречит (contradiction).
    gem: { rawScore: 7.7, support: 7.5, supportConf: 0.05, contradiction: 6.5, noticeable: 0.1 },
    dim: { score: 6.8 },

    // Страны, чьё кино всегда приглушается и никогда не подсвечивается, какой бы ни была
    // оценка: у такого кино IMDb часто завышен массовым голосованием внутри страны.
    // Страна берётся из строки «2026, Индия, Триллеры» на карточке каталога.
    mutedCountries: ['Индия', 'Турция', 'Таиланд', 'Филиппины', 'Индонезия', 'Пакистан', 'Иран', 'Египет'],
};

/**
 * Возвращает страну из списка mutedCountries, если она есть в строке карточки, иначе null.
 * @param {string} meta  например «2026 - ..., Индия, Мелодрамы»
 */
function mutedCountry(meta, cfg = CONFIG) {
    const parts = String(meta || '').split(',').map(p => p.trim());
    return parts.find(p => cfg.mutedCountries.includes(p)) || null;
}

/**
 * @param {Object<string, [number, number]>} rates  { site: [8.1, 1234], imdb: [7.9, 5000], ... }
 * @returns {{tier: string, score: number|null, raw: number|null, evidence: number}}
 *   tier: 'top' | 'good' | 'gem' | 'neutral' | 'dim'
 */
function evaluate(rates, cfg = CONFIG) {
    let num = cfg.priorWeight * cfg.prior;
    let den = cfg.priorWeight;
    let rawNum = 0;
    let evidence = 0;
    const used = [];

    for (const [name, src] of Object.entries(cfg.sources)) {
        const r = rates[name];
        if (!r || !(r[0] > 0) || !(r[1] > 0)) continue;
        const value = r[0] + src.offset;
        const votes = r[1];
        const conf = src.w * votes / (votes + src.m);
        num += conf * value;
        den += conf;
        rawNum += conf * value;
        evidence += conf;
        used.push({ value, conf, solid: votes >= src.solid, standalone: src.standalone });
    }
    const solid = used.filter(s => s.solid).map(s => s.value);

    if (evidence < cfg.minEvidence) {
        return { tier: 'neutral', score: null, raw: null, evidence };
    }

    const score = num / den;
    const raw = rawNum / evidence;
    const enough = evidence >= cfg.enoughEvidence;
    let tier = 'neutral';

    if (score >= cfg.top.score
        && solid.length >= cfg.top.solidSources
        && solid.every(v => v >= cfg.top.sourceMin)) {
        tier = 'top';
    } else if (enough && score >= cfg.good.score) {
        tier = 'good';
    } else if (!enough
        && raw >= cfg.gem.rawScore
        && used.some(s => s.standalone && s.value >= cfg.gem.support && s.conf >= cfg.gem.supportConf)
        && used.every(s => s.conf < cfg.gem.noticeable || s.value >= cfg.gem.contradiction)) {
        tier = 'gem';
    } else if (enough && score < cfg.dim.score) {
        tier = 'dim';
    }

    return { tier, score, raw, evidence };
}

// ---------------------------------------------------------------------------
// Загрузка данных
// ---------------------------------------------------------------------------

// Запросы идут по одному с паузой, как в старой версии: на всплеск запросов
// сайт отвечает блокировкой IP (403).
const REQUEST_DELAY_MS = 300;
const CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const CACHE_PREFIX = 'hr-rating:v2:';
const MAX_RETRIES = 3;

let blocked = false; // сайт ответил 403 — больше ничего не запрашиваем

function parseNumber(text) {
    const v = parseFloat(String(text || '').replace(/[^\d.,]/g, '').replace(',', '.'));
    return Number.isFinite(v) ? v : null;
}

function parseCount(text) {
    const v = parseInt(String(text || '').replace(/\D/g, ''), 10);
    return Number.isFinite(v) ? v : null;
}

/** Достаёт все рейтинги из ответа quick_content.php. */
function parseQuickContent(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const rates = {};

    const site = doc.querySelector('.b-content__bubble_rating');
    if (site) {
        const value = parseNumber(site.querySelector('b')?.textContent);
        const text = site.textContent;
        const votes = parseCount(text.slice(text.lastIndexOf('(') + 1, text.lastIndexOf(')')));
        if (value && votes) rates.site = [value, votes];
    }

    for (const el of doc.querySelectorAll('.b-content__bubble_rates span[class]')) {
        const name = [...el.classList].find(c => c in CONFIG.sources);
        if (!name) continue;
        const value = parseNumber(el.querySelector('b')?.textContent);
        const votes = parseCount(el.querySelector('i')?.textContent);
        if (value && votes) rates[name] = [value, votes];
    }

    return rates;
}

function cacheGet(id) {
    try {
        const entry = JSON.parse(localStorage.getItem(CACHE_PREFIX + id));
        if (entry && Date.now() - entry.t < CACHE_TTL_MS) return entry.rates;
    } catch (e) { /* битая запись — просто перезапросим */ }
    return null;
}

function cacheSet(id, rates) {
    try {
        localStorage.setItem(CACHE_PREFIX + id, JSON.stringify({ t: Date.now(), rates }));
    } catch (e) { /* переполнен localStorage — работаем без кэша */ }
}

async function getRates(id) {
    const cached = cacheGet(id);
    if (cached) return cached;

    const url = `${location.origin}/engine/ajax/quick_content.php?id=${id}`;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        if (blocked) return null;
        const response = await fetch(url, { credentials: 'same-origin' });
        if (response.ok) {
            const rates = parseQuickContent(await response.text());
            // Пустой ответ (проверка на бота, нет оценок) не кэшируем, чтобы не залипал на 3 дня.
            if (Object.keys(rates).length) cacheSet(id, rates);
            return rates;
        }
        if (response.status === 403) {
            blocked = true;
            console.warn('[HDrezka rating] Сайт ответил 403, запросы рейтингов остановлены.');
            return null;
        }
        if (response.status !== 503 && response.status !== 429) {
            throw new Error(`HTTP ${response.status}`);
        }
        await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
    }
    throw new Error('Too many retries');
}

// ---------------------------------------------------------------------------
// Отрисовка
// ---------------------------------------------------------------------------

const TIER_CLASSES = ['hr-top', 'hr-good', 'hr-gem', 'hr-neutral', 'hr-dim'];

function injectStyles() {
    const style = document.createElement('style');
    style.textContent = `
        .b-content__inline_item .b-content__inline_item-cover,
        .b-content__inline_item .b-content__inline_item-link {
            transition: filter .2s ease, opacity .2s ease;
        }
        .b-content__inline_item-cover span.cat i.entity {
            font-weight: bold;
        }
        .hr-sources {
            font-size: 11px;
            line-height: 1.3;
            color: #8a9aa5;
            margin: 2px 0;
        }

        /* Рамки рисуем внутри обложки: карточка обрезает всё, что снаружи */
        .hr-top .b-content__inline_item-cover::after,
        .hr-good .b-content__inline_item-cover::after,
        .hr-gem .b-content__inline_item-cover::after {
            content: '';
            position: absolute;
            inset: 0;
            pointer-events: none;
            z-index: 1;
        }
        .hr-top .b-content__inline_item-cover span.cat,
        .hr-good .b-content__inline_item-cover span.cat,
        .hr-gem .b-content__inline_item-cover span.cat {
            z-index: 2;
        }

        /* Топ: много голосов в нескольких источниках и высокая оценка */
        .hr-top .b-content__inline_item-cover::after {
            box-shadow: inset 0 0 0 3px #f5c518, inset 0 0 24px 4px rgba(245, 197, 24, .6);
        }
        .hr-top .b-content__inline_item-cover span.cat {
            background-color: #f5c518 !important;
        }
        .hr-top .b-content__inline_item-cover span.cat i.entity {
            color: #000 !important;
            font-size: 18px !important;
        }
        .hr-top .b-content__inline_item-link > a {
            color: #f5c518 !important;
        }

        /* Хорошее: уверенно выше среднего */
        .hr-good .b-content__inline_item-cover::after {
            box-shadow: inset 0 0 0 3px #2ecc71;
        }
        .hr-good .b-content__inline_item-cover span.cat {
            background-color: #27ae60 !important;
        }
        .hr-good .b-content__inline_item-cover span.cat i.entity {
            color: #fff !important;
            font-size: 16px !important;
        }

        /* Стоит глянуть: голосов пока мало, но оценки высокие */
        .hr-gem .b-content__inline_item-cover::after {
            box-shadow: inset 0 0 0 2px #b388ff;
        }
        .hr-gem .b-content__inline_item-cover span.cat {
            background-color: #7c4dff !important;
        }
        .hr-gem .b-content__inline_item-cover span.cat i.entity {
            color: #fff !important;
            font-size: 15px !important;
        }

        .hr-neutral .b-content__inline_item-cover span.cat i.entity {
            color: #fff !important;
            font-size: 12px !important;
        }

        /* Данных достаточно, и оценка низкая: приглушаем, при наведении возвращаем */
        .hr-dim .b-content__inline_item-cover {
            filter: grayscale(.7) brightness(.6);
            opacity: .75;
        }
        .hr-dim .b-content__inline_item-link {
            opacity: .6;
        }
        .hr-dim .b-content__inline_item-cover span.cat i.entity {
            color: #fff !important;
            font-size: 11px !important;
        }
        .hr-dim:hover .b-content__inline_item-cover,
        .hr-dim:hover .b-content__inline_item-link {
            filter: none;
            opacity: 1;
        }
    `;
    document.head.appendChild(style);
}

function formatCount(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(1).replace('.0', '') + 'M';
    if (n >= 1e5) return Math.round(n / 1e3) + 'K';
    if (n >= 1e3) return (n / 1e3).toFixed(1).replace('.0', '') + 'K';
    return String(n);
}

const TIER_ICONS = { top: '🏆 ', gem: '💎 ' };
const TIER_TITLES = {
    top: 'Топ: высокая оценка и много голосов',
    good: 'Хорошее: уверенно выше среднего',
    gem: 'Стоит глянуть: данных пока немного, но оценки высокие',
    neutral: 'Недостаточно данных или средняя оценка',
    dim: 'Ниже среднего',
};

function cardCountryMuted(item) {
    const meta = item.querySelector('.b-content__inline_item-link > div:not(.hr-sources)');
    return meta ? mutedCountry(meta.textContent) : null;
}

function renderMuted(item, country) {
    item.classList.remove(...TIER_CLASSES);
    item.classList.add('hr-dim');
    item.title = `Приглушено: ${country} (список mutedCountries)`;
}

// Бейдж: «🏆 8.6 · 3.3M» — оценка и число голосов самого крупного источника,
// чтобы сразу было видно, насколько оценке можно верить.
function badgeText(result, votes, muted) {
    let text;
    if (muted) text = result.score.toFixed(1);
    // 💎 выделен за высокую среднюю оценку источников — её и показываем.
    else if (result.tier === 'gem') text = TIER_ICONS.gem + result.raw.toFixed(1);
    // У нейтральных данных мало, отсюда «~».
    else if (result.tier === 'neutral') text = '~' + result.score.toFixed(1);
    else text = (TIER_ICONS[result.tier] || '') + result.score.toFixed(1);
    return votes ? `${text} · ${formatCount(votes)}` : text;
}

function render(item, rates) {
    const result = evaluate(rates);
    const country = cardCountryMuted(item);
    item.classList.remove(...TIER_CLASSES);
    item.classList.add(country ? 'hr-dim' : 'hr-' + result.tier);

    const sources = Object.entries(CONFIG.sources)
        .filter(([name]) => rates[name])
        .map(([name, src]) => `${src.label} ${rates[name][0]} (${formatCount(rates[name][1])})`);

    const maxVotes = Math.max(0, ...Object.keys(CONFIG.sources).map(name => rates[name]?.[1] || 0));
    const badge = item.querySelector('.b-content__inline_item-cover span.cat i.entity');
    if (badge) {
        badge.innerText = result.score === null
            ? (rates.site ? `${rates.site[0]} - ${formatCount(rates.site[1])}` : badge.innerText)
            : badgeText(result, maxVotes, !!country);
    }

    const link = item.querySelector('.b-content__inline_item-link');
    if (link && sources.length) {
        let line = link.querySelector('.hr-sources');
        if (!line) {
            line = document.createElement('div');
            line.className = 'hr-sources';
            link.querySelector('a')?.after(line);
        }
        line.textContent = sources.join(' · ');
    }

    item.title = [
        country ? `Приглушено: ${country} (список mutedCountries)` : TIER_TITLES[result.tier],
        result.score === null ? null : `Итоговая оценка: ${result.score.toFixed(2)}`,
        ...sources,
    ].filter(Boolean).join('\n');
}

function adBlock() {
    const classes = ['.b-post__mixedtext', '.b-post__rating_table'];
    classes.forEach(function(className) {
        const el = document.querySelector(className);
        if (el && el.nextElementSibling) {
            el.nextElementSibling.remove();
        }
    });
}

async function main() {
    injectStyles();

    const items = [...document.querySelectorAll('.b-content__inline .b-content__inline_item')];

    // Сначала мгновенно рисуем всё, что есть в кэше, и приглушаем кино из mutedCountries,
    // потом по одному догружаем остальное; приглушённые — в самом конце очереди.
    const pending = [];
    const mutedPending = [];
    for (const item of items) {
        const country = cardCountryMuted(item);
        const cached = cacheGet(item.getAttribute('data-id'));
        if (cached) render(item, cached);
        else if (country) { renderMuted(item, country); mutedPending.push(item); }
        else pending.push(item);
    }
    pending.push(...mutedPending);

    for (const item of pending) {
        if (blocked) break;
        const id = item.getAttribute('data-id');
        try {
            const rates = await getRates(id);
            if (rates) render(item, rates);
        } catch (error) {
            console.error(`[HDrezka rating] ID ${id}: ${error}`);
        }
        await new Promise(resolve => setTimeout(resolve, REQUEST_DELAY_MS));
    }

    adBlock();
}

if (typeof window === 'undefined') {
    // Запуск в Node для тестов: test/evaluate.test.js
    module.exports = { evaluate, mutedCountry, CONFIG };
} else if (document.readyState === 'complete') {
    main();
} else {
    window.addEventListener('load', main);
}
