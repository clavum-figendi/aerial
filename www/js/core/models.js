// Hardware hints are coarse and sometimes absent. Keep large downloads opt-in.
export function recommendDevice(device) {
  const { hardwareConcurrency: cores, deviceMemory: ram, connection, gpu } = device;
  if (connection?.saveData || ['slow-2g', '2g'].includes(connection?.effectiveType)) return 'saver';
  if (!cores || cores <= 4 || (ram && ram <= 4)) return 'fast';
  if (gpu && ram >= 8 && cores >= 12 && !device.userAgentData?.mobile && !/Android|Mobile/i.test(device.userAgent ?? '')) return 'quality';
  return 'balanced';
}

export const WHISPER = [
  ['onnx-community/whisper-tiny', 'Tiny · fastest'],
  ['onnx-community/whisper-base', 'Base · balanced'],
  ['onnx-community/whisper-small', 'Small · more detail'],
  ['Xenova/whisper-medium', 'Medium · large download'],
  ['onnx-community/whisper-large-v3-turbo', 'Large V3 Turbo · high memory'],
];
export const SPEAKERS = [
  ['Xenova/wavlm-base-sv', 'WavLM Base'],
  ['Xenova/wavlm-base-plus-sv', 'WavLM Base Plus'],
];
export const TRANSLATION = [
  ['pair', 'Opus-MT · small pairs only'],
  ['auto', 'Opus-MT, then M2M100'],
  ['Xenova/m2m100_418M', 'M2M100 · multilingual'],
  ['Xenova/nllb-200-distilled-600M', 'NLLB 600M · noncommercial'],
];

// Only local processing choices. A profile never opts someone into a cloud provider.
export const PROFILES = {
  saver: { label: 'Data saver', sttModel: WHISPER[0][0], diarize: false, translateModel: 'pair', noiseWindow: '512', lookup: 'minimal' },
  fast: { label: 'Fast', sttModel: WHISPER[0][0], diarize: false, translateModel: 'pair', noiseWindow: '512', lookup: 'quick' },
  balanced: { label: 'Balanced', sttModel: WHISPER[1][0], diarize: false, translateModel: 'auto', noiseWindow: '1024', lookup: 'full' },
  quality: { label: 'Quality', sttModel: WHISPER[2][0], diarize: true, translateModel: 'auto', noiseWindow: '2048', lookup: 'full' },
};
export function tuning(profile) {
  const { label, ...values } = PROFILES[profile];
  return values;
}

const groq = 'https://api.groq.com/openai/v1';
const gemini = 'https://generativelanguage.googleapis.com/v1beta/openai';
const openai = 'https://api.openai.com/v1';
export const KEYS = {
  groqKey: ['Groq', 'https://console.groq.com/keys'],
  geminiKey: ['Gemini', 'https://aistudio.google.com/apikey'],
  routerKey: ['OpenRouter', 'https://openrouter.ai/settings/keys'],
  openaiKey: ['OpenAI', 'https://platform.openai.com/api-keys'],
};
const service = (label, url, model, key) => ({ label, url, model, key });
export const SPEECH = {
  turbo: service('Groq · Turbo · free tier', groq, 'whisper-large-v3-turbo', 'groqKey'),
  large: service('Groq · Large V3 · free tier', groq, 'whisper-large-v3', 'groqKey'),
  gemini: service('Gemini Transcribe · free tier', 'https://generativelanguage.googleapis.com/v1beta/interactions', 'gemini-transcribe-1', 'geminiKey'),
  whisper: service('OpenAI · Whisper · paid', openai, 'whisper-1', 'openaiKey'),
  localServer: service('Local Whisper server · port 8000', 'http://localhost:8000/v1', 'Systran/faster-whisper-small'),
};
export const CHAT = {
  router: service('OpenRouter · free models', 'https://openrouter.ai/api/v1', 'openrouter/free', 'routerKey'),
  groqFast: service('Groq · GPT-OSS 20B · free tier', groq, 'openai/gpt-oss-20b', 'groqKey'),
  groqLarge: service('Groq · GPT-OSS 120B · free tier', groq, 'openai/gpt-oss-120b', 'groqKey'),
  flashLite: service('Gemini 3.5 Flash-Lite · free tier', gemini, 'gemini-3.5-flash-lite', 'geminiKey'),
  flash: service('Gemini 3.6 Flash · free tier', gemini, 'gemini-3.6-flash', 'geminiKey'),
  ollamaFast: service('Ollama · Qwen3 1.7B · local', 'http://localhost:11434/v1', 'qwen3:1.7b'),
  ollamaLarge: service('Ollama · Qwen3 8B · local', 'http://localhost:11434/v1', 'qwen3:8b'),
  mini: service('OpenAI · GPT-4.1 mini · paid', openai, 'gpt-4.1-mini', 'openaiKey'),
};

// Named services use only their own key. Never copy custom endpoint credentials.
export function resolveService(catalogue, id, config) {
  if (!Object.hasOwn(catalogue, id)) return null;
  const { url, model, key } = catalogue[id];
  return { url, model, token: key ? config[key] : '', missing: key && !config[key] ? KEYS[key][0] : '' };
}

// NLLB uses FLORES language + script identifiers. Pick one script per radio language.
const flores = {
  en: 'eng_Latn', zh: 'zho_Hans', de: 'deu_Latn', es: 'spa_Latn', ru: 'rus_Cyrl', ko: 'kor_Hang',
  fr: 'fra_Latn', ja: 'jpn_Jpan', pt: 'por_Latn', tr: 'tur_Latn', pl: 'pol_Latn', ca: 'cat_Latn',
  nl: 'nld_Latn', ar: 'arb_Arab', sv: 'swe_Latn', it: 'ita_Latn', id: 'ind_Latn', hi: 'hin_Deva',
  fi: 'fin_Latn', vi: 'vie_Latn', he: 'heb_Hebr', uk: 'ukr_Cyrl', el: 'ell_Grek', ms: 'zsm_Latn',
  cs: 'ces_Latn', ro: 'ron_Latn', da: 'dan_Latn', hu: 'hun_Latn', ta: 'tam_Taml', no: 'nob_Latn',
  th: 'tha_Thai', ur: 'urd_Arab', hr: 'hrv_Latn', bg: 'bul_Cyrl', lt: 'lit_Latn', mi: 'mri_Latn',
  ml: 'mal_Mlym', cy: 'cym_Latn', sk: 'slk_Latn', te: 'tel_Telu', fa: 'pes_Arab', lv: 'lvs_Latn',
  bn: 'ben_Beng', sr: 'srp_Cyrl', az: 'azj_Latn', sl: 'slv_Latn', kn: 'kan_Knda', et: 'est_Latn',
  eu: 'eus_Latn', is: 'isl_Latn', hy: 'hye_Armn', ne: 'npi_Deva', mn: 'khk_Cyrl', bs: 'bos_Latn',
  kk: 'kaz_Cyrl', sq: 'als_Latn', sw: 'swh_Latn', gl: 'glg_Latn', mr: 'mar_Deva', pa: 'pan_Guru',
  si: 'sin_Sinh', km: 'khm_Khmr', sn: 'sna_Latn', yo: 'yor_Latn', so: 'som_Latn', af: 'afr_Latn',
  oc: 'oci_Latn', ka: 'kat_Geor', be: 'bel_Cyrl', tg: 'tgk_Cyrl', sd: 'snd_Arab', gu: 'guj_Gujr',
  am: 'amh_Ethi', yi: 'ydd_Hebr', lo: 'lao_Laoo', uz: 'uzn_Latn', fo: 'fao_Latn', ht: 'hat_Latn',
  ps: 'pbt_Arab', tk: 'tuk_Latn', nn: 'nno_Latn', mt: 'mlt_Latn', sa: 'san_Deva', lb: 'ltz_Latn',
  my: 'mya_Mymr', bo: 'bod_Tibt', tl: 'tgl_Latn', mg: 'plt_Latn', as: 'asm_Beng', tt: 'tat_Cyrl',
  ln: 'lin_Latn', ha: 'hau_Latn', ba: 'bak_Cyrl', jw: 'jav_Latn', su: 'sun_Latn', yue: 'yue_Hant',
};
export function translationCodes(model, from, to) {
  if (!model.includes('nllb-200')) return { src_lang: from, tgt_lang: to };
  if (!flores[from] || !flores[to]) throw new Error('NLLB does not support this language pair');
  return { src_lang: flores[from], tgt_lang: flores[to] };
}
