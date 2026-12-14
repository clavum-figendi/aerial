// Advert detection. Evidence, strongest first: ad markers in stream metadata (ad servers announce
// their own breaks), then what is being said (transcript wording), optionally judged by a language model.

import { settings } from '../core/store.js';
import { chat, llmReady } from './llm.js';

const PHRASES = {
  en: ['call now', 'order now', 'limited time', 'offer ends', 'terms and conditions', 'conditions apply', 'apply today', 'visit us', 'sponsored by', 'brought to you by', 'save up to', 'percent off', 'free shipping', 'free delivery', 'financing', 'sale ends', 'while supplies last', 'download the app', 'sign up today', 'promo code', 'discount', 'near you', 'book now', 'buy now', 'shop now', 'our stores', 'in store', 'money back', 'free quote', 'free trial', 'low prices', 'best price', 'special offer', 'find out more at', 'learn more at', 'available at', 'participating'],
  de: ['jetzt bestellen', 'jetzt anrufen', 'nur für kurze zeit', 'solange der vorrat reicht', 'angebot', 'rabatt', 'prozent', 'gratis', 'kostenlos', 'jetzt sichern', 'mehr infos unter', 'mehr unter', 'in ihrer nähe', 'präsentiert von', 'sparen sie', 'günstig', 'aktion', 'jetzt neu', 'bei ihrem', 'fachhändler', 'finanzierung', 'zu risiken und nebenwirkungen', 'nur bei', 'ab sofort', 'gültig bis', 'jetzt online', 'unverbindliche preisempfehlung'],
  fr: ['appelez', 'offre', 'promotion', 'remise', 'gratuit', 'pour cent', 'dès maintenant', "jusqu'au", 'rendez-vous sur', 'en magasin', 'profitez', 'prix', 'livraison', 'voir conditions', 'sans engagement', 'près de chez vous', 'vous est présenté par', 'crédit', 'économisez', 'à partir de'],
  es: ['llame ahora', 'oferta', 'descuento', 'gratis', 'por ciento', 'promoción', 'visite', 'compre', 'ahorre', 'solo por', 'hasta el', 'envío', 'precio', 'patrocinado por', 'cerca de ti', 'financiación', 'sin compromiso', 'consulte condiciones', 'desde solo', 'aprovecha'],
  it: ['chiama ora', 'offerta', 'sconto', 'gratis', 'per cento', 'promozione', 'solo fino al', 'risparmia', 'prezzo', 'vieni a trovarci', 'offerto da', 'finanziamento', 'consegna', 'scopri di più su', 'a partire da', 'approfitta', 'punto vendita', 'senza impegno'],
  pt: ['ligue já', 'oferta', 'desconto', 'grátis', 'por cento', 'promoção', 'aproveite', 'preço', 'visite', 'patrocinado por', 'entrega', 'a partir de', 'sem compromisso', 'financiamento', 'só até', 'perto de si', 'compre já'],
  nl: ['bel nu', 'aanbieding', 'korting', 'gratis', 'procent', 'actie', 'bestel nu', 'profiteer', 'prijs', 'kijk op', 'bij jou in de buurt', 'mogelijk gemaakt door', 'op is op', 'nu verkrijgbaar', 'vanaf', 'geldig tot', 'financiering'],
};
const DOMAIN = /\b[\w-]+\s?(?:\.|\b(?:dot|punkt|punto|point|ponto)\b)\s?(?:com|net|org|de|fr|es|it|ch|at|nl|pt|io|co(?:\.uk)?)\b/giu;
const PHONE = /(?:\d[\s.-]?){7,}/g;
const PRICE = /[$€£]\s?\d|\d+(?:[.,]\d+)?\s?(?:dollars?|euros?|pounds?|franken|francs?|bucks|€|\$|£|%)/giu;

const count = (text, pattern) => text.match(pattern)?.length ?? 0;

/** 0..1 likelihood that a transcript excerpt is an advert, from wording alone. */
export function adScore(text, lang = 'en') {
  const lower = text.toLowerCase();
  const words = lower.split(/\s+/).length;
  if (words < 6) return 0;
  const phrases = [...(PHRASES[lang] ?? []), ...(lang === 'en' ? [] : PHRASES.en)];
  const points =
    phrases.reduce((sum, phrase) => sum + (lower.includes(phrase) ? 1 : 0), 0) +
    2 * count(lower, DOMAIN) + 2 * count(lower, PHONE) + 1.5 * count(lower, PRICE);
  const density = points / Math.sqrt(words / 25); // normalised to a ~10 s excerpt
  return 1 - Math.exp(-density / 2.5);
}

/** Wording score, or a language model's verdict when one is configured. */
export async function judgeAd(text, lang) {
  if (!settings.judgeAds || !llmReady()) return adScore(text, lang);
  try {
    const verdict = await chat(
      'You label short live-radio transcript excerpts. Reply with JSON {"ad": number} where ad is the probability (0..1) that the excerpt is a paid commercial, sponsorship message or station promo rather than editorial content.',
      text,
      { json: true, timeout: 4500 },
    );
    return Math.min(1, Math.max(0, Number(verdict.ad) || 0));
  } catch {
    return adScore(text, lang);
  }
}

/** Is stream time `t` inside one of the ad regions? */
export const inAdBreak = (regions, t) => regions.some(([start, end]) => t >= start && t < (end ?? Infinity));

const ICY_LAG = 2; // metadata is sampled slightly behind the audio it describes
const MAX_BREAK = 360;
const DISMISS_QUIET_SEC = 240;
const KEEP = 12;

/** Maintains the list of ad regions [start, end|null] in stream seconds. */
export class AdTracker {
  regions = [];
  #open = null; // { start, source }
  #pending = null; // start of a "maybe" excerpt that precedes a confirmed one
  #clean = 0;
  #cleanFrom = 0;
  #trustSpeechFrom = 0; // after the listener overrules a detection, wording is ignored for a while

  constructor(onChange) {
    this.onChange = onChange;
  }

  #begin(start, source, end = null) {
    if (this.#open) return;
    const last = this.regions.at(-1);
    if (last && last[1] != null && start - last[1] < 4) { last[1] = end; start = last[0]; } // merge with the previous break
    else this.regions.push([start, end]);
    if (this.regions.length > KEEP) this.regions.shift();
    if (end == null) this.#open = { start, source };
    this.#clean = 0;
    this.onChange(this.regions);
  }

  #end(at) {
    if (!this.#open) return;
    const region = this.regions.at(-1);
    region[1] = Math.max(at, region[0]);
    this.#open = null;
    this.#pending = null;
    this.onChange(this.regions);
  }

  metadata(meta, t) {
    if (meta.ad) this.#begin(Math.max(0, t - ICY_LAG), 'metadata', meta.ad.durationSec ? t - ICY_LAG + meta.ad.durationSec : null);
    else if (this.#open?.source === 'metadata') this.#end(Math.max(0, t - ICY_LAG));
  }

  /** The listener says the break around `at` is not an advert: drop it and stop second-guessing for a while. */
  dismiss(at) {
    this.regions = this.regions.filter(([start, end]) => !(at >= start - 5 && at < (end ?? Infinity)));
    this.#open = this.#pending = null;
    this.#trustSpeechFrom = at + DISMISS_QUIET_SEC;
    this.onChange(this.regions);
  }

  speech(t0, t1, score) {
    if (t0 < this.#trustSpeechFrom) return;
    const confirm = 0.8 - 0.5 * settings.adSensitivity;
    if (score >= confirm) {
      this.#begin(this.#pending ?? t0, 'speech');
      this.#pending = null;
      this.#clean = 0;
    } else if (score >= confirm / 2) {
      this.#pending ??= t0;
      this.#clean = 0;
    } else {
      this.#pending = null;
      if (this.#clean++ === 0) this.#cleanFrom = t0;
      if (this.#open?.source === 'speech' && this.#clean >= 2) this.#end(this.#cleanFrom);
    }
    if (this.#open && t1 - this.#open.start > MAX_BREAK) this.#end(t1);
  }

  /** Music has played without speech since `since`: a speech-detected break is over. */
  music(since) {
    if (this.#open?.source === 'speech') this.#end(since);
  }
}
