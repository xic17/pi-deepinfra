/**
 * DeepInfra Provider Extension para Pi
 *
 * Registra DeepInfra (API compatible con OpenAI) con descubrimiento dinámico
 * de modelos desde https://api.deepinfra.com/v1/openai/models.
 *
 * Contrato de refreshModels (forma legacy):
 *   - Fase offline (allowNetwork=false): restaura el catálogo persistido en
 *     context.stored (o el fallback si no existe).
 *   - Fase de red (allowNetwork=true): respeta `force` y una frescura de 6 h;
 *     obtiene el catálogo, lo persiste con publish({ persist }) y lo devuelve.
 *
 * Requisitos:
 *   export DEEPINFRA_API_KEY="..."   (o credencial en ~/.pi/agent/auth.json)
 *
 * Verifica con: pi --list-models | grep deepinfra
 * Recarga en sesión activa con: /reload
 */

import type {
	ExtensionAPI,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import type {
	OAuthCredentials,
	OAuthLoginCallbacks,
	RefreshModelsContext,
} from "@earendil-works/pi-ai/compat";

const BASE_URL = "https://api.deepinfra.com/v1/openai";
const CATALOG_URL = "https://api.deepinfra.com/v1/openai/models";
const FRESHNESS_MS = 6 * 60 * 60 * 1000; // 6 horas

// ---------------------------------------------------------------------------
// Catálogo de respaldo (se usa si no hay catálogo persistido ni red)
// Datos verificados del catálogo real de DeepInfra.
// ---------------------------------------------------------------------------

const FALLBACK_MODELS: ProviderModelConfig[] = [
	{
		type: "chat",
		id: "deepseek-ai/DeepSeek-V4-Flash",
		name: "DeepSeek V4 Flash",
		input: ["text"],
		cost: { input: 0.09, output: 0.18, cacheRead: 0.018, cacheWrite: 0 },
		contextWindow: 1048576,
		maxTokens: 1048576,
		reasoning: true,
	},
];

// ---------------------------------------------------------------------------
// Conversión del catálogo de DeepInfra a configuración de modelos de Pi
// ---------------------------------------------------------------------------

interface DeepInfraCatalogEntry {
	id: string;
	metadata?: {
		context_length?: number;
		max_tokens?: number;
		pricing?: {
			input_tokens?: number;
			output_tokens?: number;
			cache_read_tokens?: number;
		};
		tags?: string[];
	};
}

function catalogToConfigs(raw: DeepInfraCatalogEntry[]): ProviderModelConfig[] {
	const models: ProviderModelConfig[] = [];

	for (const entry of raw) {
		const meta = entry.metadata ?? {};
		const tags = meta.tags ?? [];

		// Solo modelos de chat; excluye TTS, embeddings, rerankers, deprecados…
		if (!tags.includes("chat")) continue;
		if (tags.includes("deprecated")) continue;

		const contextWindow = meta.context_length ?? 32768;
		const shortName = entry.id.includes("/") ? entry.id.split("/")[1] : entry.id;

		models.push({
			type: "chat",
			id: entry.id,
			name: shortName,
			input: tags.includes("vlm") || tags.includes("vision") ? ["text", "image"] : ["text"],
			cost: {
				input: meta.pricing?.input_tokens ?? 0,
				output: meta.pricing?.output_tokens ?? 0,
				cacheRead: meta.pricing?.cache_read_tokens ?? 0,
				cacheWrite: 0,
			},
			contextWindow,
			maxTokens: Math.min(meta.max_tokens ?? contextWindow, contextWindow),
			// Solo marcamos reasoning cuando el modelo acepta `reasoning_effort`
			// (parámetro OpenAI); evita errores en modelos que no lo soportan.
			reasoning: tags.includes("reasoning_effort"),
		});
	}

	// Orden estable para el picker
	models.sort((a, b) => a.id.localeCompare(b.id));
	return models;
}

/** Restaura configs de chat desde el snapshot persistido. */
function storedToConfigs(storedModels: readonly unknown[]): ProviderModelConfig[] {
	const configs: ProviderModelConfig[] = [];
	for (const model of storedModels) {
		const m = model as ProviderModelConfig | undefined;
		if (m && m.type === "chat" && m.id && m.contextWindow && m.maxTokens && m.cost) {
			configs.push(m);
		}
	}
	return configs;
}

// ---------------------------------------------------------------------------
// Descubrimiento dinámico
// ---------------------------------------------------------------------------

async function refreshDeepInfraModels(context: RefreshModelsContext): Promise<ProviderModelConfig[]> {
	// Fase offline: restaurar el catálogo persistido (o el fallback).
	if (!context.allowNetwork) {
		const cached = storedToConfigs(context.stored?.models ?? []);
		return cached.length > 0 ? cached : FALLBACK_MODELS;
	}

	// Fase de red: respetar la frescura salvo force explícito.
	const cached = storedToConfigs(context.stored?.models ?? []);
	if (!context.force && cached.length > 0) {
		const checkedAt = context.stored?.checkedAt ?? 0;
		if (Date.now() - checkedAt < FRESHNESS_MS) {
			return cached;
		}
	}

	const cred = context.credential as { apiKey?: string; access?: string } | undefined;
	const apiKey = cred?.apiKey ?? cred?.access;
	const headers: Record<string, string> = { Accept: "application/json" };
	if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

	// El catálogo es público: si la clave es inválida (401/403), reintenta sin auth.
	let response = await fetch(CATALOG_URL, { headers, signal: context.signal });
	if ((response.status === 401 || response.status === 403) && apiKey) {
		delete headers.Authorization;
		response = await fetch(CATALOG_URL, { headers, signal: context.signal });
	}
	if (!response.ok) {
		throw new Error(`DeepInfra catalog HTTP ${response.status}`);
	}

	const data = (await response.json()) as { data?: DeepInfraCatalogEntry[] };
	const models = catalogToConfigs(data.data ?? []);
	if (models.length === 0) {
		throw new Error("DeepInfra devolvió un catálogo vacío o sin modelos de chat");
	}

	// Persistir para que las fases offline de futuras sesiones lo restauren.
	await context.publish({
		persist: { models, checkedAt: Date.now() },
	});

	return models;
}

/** Expira en ~10 años; la API key de DeepInfra no tiene caducidad conocida. */
const KEY_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Registro del proveedor
// ---------------------------------------------------------------------------

export default function deepinfraProvider(pi: ExtensionAPI) {
	pi.registerProvider("deepinfra", {
		name: "DeepInfra",
		baseUrl: BASE_URL,
		apiKey: "$DEEPINFRA_API_KEY",
		api: "openai-completions",
		models: FALLBACK_MODELS,
		refreshModels: refreshDeepInfraModels,
		oauth: {
			name: "DeepInfra",
			// Flujo de entrada manual de API key (DeepInfra no usa OAuth real).
			// La credencial guardada en auth.json tiene precedencia sobre
			// $DEEPINFRA_API_KEY, que sigue funcionando como alternativa.
			async login(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials> {
				const key = await callbacks.onPrompt({
					message: "Introduce tu API key de DeepInfra (https://deepinfra.com/dash/keys):",
					placeholder: "sk-...",
				});
				const trimmed = key?.trim();
				if (!trimmed) {
					throw new Error("No se proporcionó ninguna API key de DeepInfra");
				}
				return {
					refresh: "",
					access: trimmed,
					expires: Date.now() + KEY_TTL_MS,
				};
			},
			// Las API keys no se refrescan: devolver la credencial tal cual.
			async refreshToken(credentials: OAuthCredentials): Promise<OAuthCredentials> {
				return credentials;
			},
			getApiKey: (credentials: OAuthCredentials) => credentials.access,
		},
	});
}
