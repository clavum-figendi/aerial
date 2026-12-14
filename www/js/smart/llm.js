// Hosted presets and user-selected OpenAI-compatible servers share the chat protocol.
import { settings } from '../core/store.js';
import { CHAT, resolveService } from '../core/models.js';
import { postJSON } from '../core/net.js';

function selected() {
  if (settings.chatService === 'custom') {
    return { url: settings.llmUrl, model: settings.llmModel, token: settings.llmKey };
  }
  return resolveService(CHAT, settings.chatService, settings);
}
export const llmReady = () => {
  if (settings.chatService === 'browser') return !!globalThis.LanguageModel;
  const service = selected();
  return !!(service?.url && service.model && !service.missing);
};

export async function chat(system, user, { json = false, timeout = 30000 } = {}) {
  if (settings.chatService === 'browser') {
    const api = globalThis.LanguageModel;
    if (!api || await api.availability() !== 'available') throw new Error('Install the browser language model or choose a different provider');
    const signal = AbortSignal.timeout(timeout);
    const session = await api.create({ signal, initialPrompts: [{ role: 'system', content: system }] });
    try {
      return parse(await session.prompt(user, { signal }), json);
    } finally {
      session.destroy();
    }
  }
  const service = selected();
  if (!llmReady()) throw new Error(service?.missing ? `Add your ${service.missing} key in Settings` : 'Choose a language model in Settings');
  const { url, token, model } = service;
  const data = await postJSON(
    `${url.replace(/\/+$/, '')}/chat/completions`,
    {
      model,
      temperature: 0,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      ...(json && { response_format: { type: 'json_object' } }),
    },
    { headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout, directOnly: settings.chatService !== 'custom' },
  );
  return parse(data.choices[0].message.content.trim(), json);
}

function parse(text, json) {
  return json ? JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) : text;
}
