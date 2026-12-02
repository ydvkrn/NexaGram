/* MSM Study - Core API bridge
 * Keeps the action/params/method/payload contract used by the existing dashboard.
 * Same-origin /api/data is a Cloudflare Pages Function that forwards to the supplied Worker.
 */
(function () {
  'use strict';

  const API_NODES = ['/api/data'];
  const STORAGE_KEY = 'msm_active_api_node';

  function safeStorageGet(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }

  function safeStorageSet(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (_) {}
  }

  async function readJsonResponse(response) {
    const text = await response.text();
    if (!text || !text.trim()) {
      throw new Error(`API returned an empty response (HTTP ${response.status}).`);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      const preview = text.slice(0, 140).replace(/\s+/g, ' ');
      throw new Error(`API returned non-JSON data (HTTP ${response.status}): ${preview}`);
    }
    if (!response.ok) {
      const detail = data?.message || data?.error || `HTTP ${response.status}`;
      throw new Error(`API request failed: ${detail}`);
    }
    return data;
  }

  window.ParchamCore = async function (actionKey, params = {}, method = 'GET', payloadBody = null) {
    if (!actionKey || typeof actionKey !== 'string') {
      throw new TypeError('ParchamCore requires a non-empty action name.');
    }

    const storedIndex = Number.parseInt(safeStorageGet(STORAGE_KEY) || '0', 10);
    const startIndex = Number.isInteger(storedIndex) && storedIndex >= 0
      ? storedIndex % API_NODES.length
      : 0;
    let lastError = null;

    for (let attempt = 0; attempt < API_NODES.length; attempt += 1) {
      const nodeIndex = (startIndex + attempt) % API_NODES.length;
      const endpoint = API_NODES[nodeIndex];

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({
            action: actionKey,
            params: params || {},
            method: method || 'GET',
            payload: payloadBody
          })
        });

        const data = await readJsonResponse(response);
        safeStorageSet(STORAGE_KEY, nodeIndex);
        return data;
      } catch (error) {
        lastError = error;
        console.warn(`[MSM Study] API endpoint ${endpoint} failed:`, error.message);
      }
    }

    throw lastError || new Error('No API endpoint is configured.');
  };
})();
