// Optional language model over any OpenAI-compatible chat endpoint (OpenAI, Groq, Ollama, LM Studio, …).

import { settings } from '../core/store.js';
import { postJSON } from '../core/net.js';

export const llmReady = () => !!(settings.llmUrl && settings.llmModel);

/** One-shot completion. With `json`, the reply is parsed as a JSON object. */
export async function chat(system, user, { json = false } = {}) {
  const data = await postJSON(
    `${settings.llmUrl.replace(/\/+$/, '')}/chat/completions`,
    {
      model: settings.llmModel,
      temperature: 0,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      ...(json && { response_format: { type: 'json_object' } }),
    },
    { headers: settings.llmKey ? { Authorization: `Bearer ${settings.llmKey}` } : {}, timeout: 30000 },
  );
  const text = data.choices[0].message.content.trim();
  return json ? JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) : text;
}
