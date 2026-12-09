# pi-deepinfra

Proveedor de [DeepInfra](https://deepinfra.com) para el agente de código
[pi](https://pi.dev), implementado como extensión de proveedor personalizado.

![estado](https://img.shields.io/badge/version-1.0.0-blue)

## Características

- **Descubrimiento dinámico de modelos**: obtiene el catálogo completo de
  DeepInfra (`/v1/openai/models`) con metadatos reales: ventana de contexto,
  límite de salida, precios por millón de tokens, soporte de razonamiento y
  visión.
- **Caché persistente**: el catálogo descubierto se guarda en
  `~/.pi/agent/models-store.json` y se **restaura sin red** en cada arranque.
- **Frescura de 6 horas**: evita peticiones innecesarias; el refresco forzado
  (`/model` tras expirar, o borrando la entrada del store) vuelve a descargar.
- **Login con API key** desde `/login`, con precedencia sobre la variable de
  entorno `DEEPINFRA_API_KEY` (ambas vías pueden coexistir).
- **Fallback offline**: si no hay catálogo ni red, queda disponible
  `deepseek-ai/DeepSeek-V4-Flash` como mínimo.
- **Filtrado inteligente**: solo modelos de chat (excluye TTS, embeddings,
  rerankers y modelos deprecados).

## Requisitos

- [pi](https://pi.dev) ≥ 1.8.0
- Una API key de DeepInfra: <https://deepinfra.com/dash/keys>

## Instalación

```bash
# Desde GitHub
pi install git:github.com/xic17/pi-deepinfra@v1.0.0

# O desde npm (si está publicado)
pi install npm:@xic17/pi-deepinfra

# Probar sin instalar
pi -e ./pi-deepinfra --list-models "deepinfra/"
```

Gestiona el paquete con `pi list`, `pi remove <fuente>` y
`pi update --extensions`.

## Configuración

### Opción A — variable de entorno

```bash
export DEEPINFRA_API_KEY="tu-api-key"   # p. ej. en ~/.bashrc
```

### Opción B — `/login`

Dentro de una sesión interactiva de pi:

1. Escribe `/login`
2. Selecciona **DeepInfra**
3. Pega tu API key

La credencial guardada en `~/.pi/agent/auth.json` tiene **precedencia** sobre
la variable de entorno. Elimínala con `/logout`.

> Nota: el comando CLI `pi auth login` no carga extensiones; el flujo de login
> para este proveedor solo está disponible desde el `/login` de la sesión.

## Uso

```bash
# Listar modelos descubiertos
pi --list-models "deepinfra/"

# Seleccionar modelo desde la sesión
pi        # /model → busca "deepinfra" · Ctrl+S para fijar como predeterminado

# Usarlo directamente en modo print
pi -p --model "deepinfra/Qwen/Qwen3-32B" "explain this code"
```

## Cómo funciona

La extensión usa la **forma legacy** de `pi.registerProvider()` con
`refreshModels`, que pi invoca en dos fases:

```
Arranque de pi
└─ Fase offline (allowNetwork=false)
   └─ Restaura el catálogo persistido en models-store.json
      (o el fallback si nunca se refrescó)

Apertura de /model
└─ Fase de red (allowNetwork=true)
   ├─ ¿Catálogo en caché con menos de 6 h y sin force? → usa la caché
   ├─ GET https://api.deepinfra.com/v1/openai/models
   │    · Authorization: Bearer <key> si hay credencial
   │    · Reintento sin auth si responde 401/403 (el catálogo es público)
   ├─ Filtra: tags incluye "chat"; excluye "deprecated"
   ├─ Mapea: context_length → contextWindow, max_tokens → maxTokens,
   │         pricing.* → cost (por millón), tags vlm/vision → input imagen,
   │         tag reasoning_effort → reasoning=true
   ├─ Persiste con publish({ persist: { models, checkedAt } })
   └─ Devuelve la lista (pi la aplica como catálogo del proveedor)
```

Detalles de diseño:

- **`reasoning` solo con `reasoning_effort`**: se marca únicamente en modelos
  que aceptan el parámetro OpenAI `reasoning_effort`; así `/thinking` no envía
  parámetros que el modelo rechazaría.
- **Errores del refresh**: si la petición falla, `refreshModels` lanza error y
  pi conserva la lista anterior (nunca se queda sin modelos).
- **Orden estable**: los modelos se ordenan alfabéticamente por ID para que el
  selector no "salte" entre refrescos.

## Solución de problemas

| Síntoma | Causa probable | Solución |
|---|---|---|
| Solo aparece un modelo (`DeepSeek V4 Flash`) | Catálogo sin refrescar | Abre `/model` con red; verifica la API key |
| `Model refresh failed for deepinfra` | Red caída o catálogo inaccesible | Reintenta; la caché persistente sigue activa |
| No aparece en `/login` | Extensión no cargada | `pi list`; revisa que el archivo esté en `extensions/` |
| Error 401 en las respuestas | API key inválida o sin saldo | Renueva la key en `/login` o `DEEPINFRA_API_KEY` |
| Quiero forzar refresco | — | Borra la clave `deepinfra` de `~/.pi/agent/models-store.json` o espera a que expire la frescura |

Depuración rápida:

```bash
DEEPINFRA_API_KEY=dummy pi --list-models "deepinfra/"   # lista sin gastar cuota
curl -s https://api.deepinfra.com/v1/openai/models | jq '.data | length'
```

## Desarrollo

```bash
git clone git@github.com:xic17/pi-deepinfra.git
cd pi-deepinfra
pi -e . --list-models "deepinfra/"   # probar sin instalar
```

En sesión activa, `/reload` recarga la extensión tras cada cambio.

### Estructura

```
pi-deepinfra/
├── package.json          # manifest pi: extensions + peerDependencies
├── extensions/
│   └── deepinfra.ts      # proveedor completo (único archivo)
├── README.md
├── CHANGELOG.md          # mostrado por pi en "Extension Updates"
├── LICENSE               # MIT
└── .gitignore
```

### Notas de implementación

- Imports de tipos desde `@earendil-works/pi-coding-agent` y
  `@earendil-works/pi-ai/compat` (ambos los provee el host; van en
  `peerDependencies`, nunca en `dependencies`).
- `jiti` compila el TypeScript en caliente; no hay paso de build.
- El keyword `pi-package` hace el paquete elegible para la
  [galería de paquetes de pi](https://pi.dev/packages).

## Licencia

[MIT](./LICENSE)
