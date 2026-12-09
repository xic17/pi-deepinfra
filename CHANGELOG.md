# Changelog

## 1.0.0 - 2026-12-09

- Proveedor DeepInfra para pi con API compatible con OpenAI.
- Descubrimiento dinámico de modelos desde `https://api.deepinfra.com/v1/openai/models`.
- Filtrado por modelos de chat (excluye TTS, embeddings, rerankers, deprecados).
- Catálogo persistente restaurado sin red; frescura de 6 h.
- Flujo de login con API key desde `/login`.
- Fallback offline con `deepseek-ai/DeepSeek-V4-Flash`.
