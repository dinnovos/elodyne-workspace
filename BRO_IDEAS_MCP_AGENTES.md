# BRO REPORTE DE IDEAS CREATIVAS

**Fecha:** 2026-05-05
**Proyecto:** `Elodyne`
**Área explorada:** Potenciar y conectar agentes IA vía MCP para mejorar, automatizar, organizar y dar visión clara
**Stack:** Rust + Axum + SurrealDB + React 18 + Vite + Tauri 2 + MCP SSE
**Modo:** Ideas Creativas

---

## Resumen del Proyecto

**Tipo:** Desktop App (workspace personal controlado por IA)
**Propósito:** Eliminar el gap entre el chat con la IA y la acción — el agente vive *dentro* del mismo espacio que el usuario, ve sus widgets, conoce su memoria semántica, y actúa directamente sobre la interfaz.
**Usuarios objetivo:** Knowledge workers, devs, profesionales con muchos proyectos paralelos que quieren que un agente IA *coordine su día* en lugar de solo responder preguntas.

**Características actuales relevantes:**
- 10 widgets flotantes (chat, kanban, knowledge graph, projects, terminal, learnings…)
- 39 herramientas MCP (knowledge·9 + kanban·7 + learnings·5 + projects·5 + canvas·3 + …)
- Canvas WS bidireccional (el agente puede abrir, cerrar, mover, animar)
- SurrealDB embebido + grafo persistente con consolidación y conflict detection
- Sistema proactivo (`elodyne-proactive`): triggers, run-logs, retry policy, ya implementado

**Estado del área explorada:**
La integración MCP es **sólida pero monoagente**: un agente Claude Code (o similar) se conecta y opera con todas las tools. Falta:

- **Coordinación multi-agente**: nada impide conectar dos agentes pero no hay capa de roles/handoffs/locks.
- **Visibilidad ejecutiva**: las tools devuelven JSON crudo; no hay un agente "observador" que sintetice el estado del proyecto.
- **Eventos reactivos hacia agentes externos**: hoy solo hay polling y `kanban_next_task`; no existe `mcp_subscribe` para que un agente reaccione a cambios en tiempo real.
- **Identidad y trazabilidad**: `created_by_name` es un string, no hay Agent Card, no hay diff por agente.

---

## Fuentes de Inspiración Consultadas

| Fuente | Tipo | Insight clave |
|--------|------|---------------|
| [MCP 2026 Roadmap (Tschopp)](https://tedt.org/MCPs-2026-Roadmap/) | Roadmap oficial | MCP avanza hacia stateless transport, server discovery, *triggers*, streaming y enterprise auth — están estandarizando lo que Elodyne ya parchea ad-hoc |
| [A2A Protocol + MCP (Google/Auth0)](https://auth0.com/blog/mcp-vs-a2a/) | Protocolo emergente | A2A complementa MCP: MCP = tools, A2A = peer-to-peer entre agentes con "Agent Cards" en JSON |
| [Context-Aware MCP — CA-MCP (arXiv)](https://arxiv.org/html/2601.11595v2) | Investigación | Servidores MCP que comparten *context memory* permiten coordinación autónoma sin orquestador central |
| [MCP Multi-Agent Orchestration (OneReach)](https://onereach.ai/blog/mcp-multi-agent-ai-collaborative-intelligence/) | Patrones enterprise | Patrones jerárquico, peer-to-peer, pipeline; "lead agent" delega a sub-agentes especializados |
| [Redesigning AI Agent Interfaces (Medium)](https://medium.com/agenticais/redesigning-ai-agent-interfaces-for-proactive-interaction-dc91d7d26676) | UX / agentic | Interfaces deben ser *dynamic, context-aware dashboards* donde agente y usuario colaboren visiblemente |
| [AI KPI Dashboard Agent](https://www.businessplusai.com/blog/ai-kpi-dashboard-agent-executive-visibility-without-the-wait) | Producto | Dashboards "agentic": un agente meta-observador sintetiza KPIs en tiempo real sin reportes manuales |
| [Microsoft AI Observability 2026](https://www.microsoft.com/en-us/microsoft-cloud/blog/2026/04/16/your-ai-steering-committees-2026-checklist-observability/) | Enterprise | "Steering committees need line-of-sight": qué agente, qué datos toca, qué hace — auditabilidad como feature core |

---

## Ideas Generadas

### Idea 1: Agent Card Registry — identidad de primera clase para cada agente

**Nivel de creatividad:** ⭐ — Conservadora
**Esfuerzo estimado:** 3-5 días — Bajo

**La idea:**
Hoy `created_by_name: "Claude"` es solo un string. Adoptar el formato **Agent Card** del protocolo A2A: cada agente que se conecta vía MCP publica un JSON con `id`, `name`, `model`, `capabilities[]`, `permissions[]`, `avatar_color`, `owner`. Elodyne lo guarda en una nueva tabla `agents` y lo vincula a *cada* tool call y nodo creado.

Resultado inmediato: en el knowledge graph y kanban, cada nodo/tarea muestra un mini-avatar coloreado del agente que lo creó/editó. Filtros por agente. Diff "qué hizo Claude vs GPT-5 esta semana". Permisos granulares (`agent:research-bot` no puede borrar nodos).

**Por qué es viable:**
- `mcp_sse.rs` ya recibe el handshake — solo hay que añadir un paso de registro.
- SurrealDB hace trivial la relación `node -[:created_by]-> agent`.
- React ya tiene `ClaudeStatus.tsx` — generalizable a `AgentBadge`.

**Tecnologías sugeridas:**
- **Agent Card JSON** (spec A2A): estándar abierto, futureproof.
- **SurrealDB** edge `created_by` con metadata.
- **TanStack Query** invalidations por `agent_id` para vistas filtradas.

**Impacto esperado:**
Auditabilidad inmediata, multi-tenancy de agentes, base para todo lo demás de esta lista. El usuario *ve quién hizo qué* — confianza ↑↑.

**Inspiración:** Spec [A2A Agent Card](https://a2a-protocol.org/latest/) + checklist de observabilidad de [Microsoft AI 2026](https://www.microsoft.com/en-us/microsoft-cloud/blog/2026/04/16/your-ai-steering-committees-2026-checklist-observability/).

---

### Idea 2: Tool Call Replay Widget — DevTools para agentes

**Nivel de creatividad:** ⭐ — Conservadora
**Esfuerzo estimado:** 1 semana — Bajo/Medio

**La idea:**
Un widget nuevo `agent-trace` (estilo Chrome DevTools Network) que muestra **cada tool call MCP en streaming**: timestamp, agente, herramienta, args (colapsable JSON), resultado, duración, errores. Botón "replay" que ejecuta de nuevo la misma llamada con los mismos args (útil para debug). Botón "explain" que pide al agente justificar por qué llamó esa tool.

Filtros: por agente, por tool, por proyecto, por status (ok/error). Highlight cuando una tool toca un nodo que ya estás viendo.

**Por qué es viable:**
- `mcp.rs` ya tiene un dispatcher centralizado — log point único.
- `elodyne-proactive` ya tiene `run_log.rs` (JSONL) — patrón idéntico, reutilizar.
- Canvas WS ya transmite eventos en tiempo real al frontend.

**Tecnologías:**
- Tabla `tool_calls` en SurrealDB con TTL configurable (30 días default).
- **virtuoso** o **react-window** para listas grandes.
- Diff viewer (`react-diff-viewer-continued`) para args repetidos.

**Impacto esperado:**
El usuario *ve al agente trabajar*. Reduce 10x el "¿qué hizo el agente y por qué?". Cuando algo sale mal, se diagnostica en 10s, no 10min.

**Inspiración:** [Microsoft AI observability](https://www.microsoft.com/en-us/microsoft-cloud/blog/2026/04/16/your-ai-steering-committees-2026-checklist-observability/) ("line-of-sight: qué hace cada agente, qué datos toca").

---

### Idea 3: MCP Subscriptions — agentes reactivos en lugar de polling

**Nivel de creatividad:** ⭐⭐ — Moderada
**Esfuerzo estimado:** 2 semanas — Medio

**La idea:**
Hoy un agente externo solo *pregunta* (`kanban_next_task`). Añadir tres tools nuevas: `mcp_subscribe(event_type, filter)`, `mcp_unsubscribe(sub_id)`, `mcp_listen()` (long-poll/SSE). Eventos: `task.moved`, `node.created`, `widget.opened`, `conflict.detected`, `deadline.near`.

Esto convierte cualquier agente externo en un *participante reactivo*: un agente "researcher" se suscribe a `node.created` con `tag:research` y autocomplementa con búsquedas web; un agente "summarizer" reacciona a `task.moved → done` y genera retrospectivas; un agente "guardian" reacciona a `conflict.detected` y propone resoluciones.

**Por qué es viable:**
- `elodyne-proactive::triggers` ya implementa el modelo internamente — exponerlo a MCP es ~80% wiring.
- El MCP roadmap 2026 lista *triggers* como feature oficial — alineamiento perfecto.
- SSE ya está en uso (`mcp_sse.rs`).

**Tecnologías:**
- **MCP triggers spec** (in-progress upstream).
- **Tokio broadcast channels** para fan-out en proceso.
- **SurrealDB live queries** como fuente de eventos para el grafo.

**Impacto esperado:**
Pasas de "agente que responde cuando lo invocas" a "ecosistema que reacciona a tu trabajo". Es el salto cualitativo más grande con el menor esfuerzo arquitectónico.

**Inspiración:** [MCP 2026 Roadmap — triggers and streaming](https://tedt.org/MCPs-2026-Roadmap/), [Camunda — MCP/A2A/ACP](https://camunda.com/blog/2025/05/mcp-acp-a2a-growing-world-inter-agent-communication/).

---

### Idea 4: Live Agent Cursors — presencia compartida en el canvas

**Nivel de creatividad:** ⭐⭐ — Moderada
**Esfuerzo estimado:** 1-2 semanas — Medio

**La idea:**
Como Figma/Notion muestran cursores de colaboradores humanos, Elodyne muestra **cursores y avatares de los agentes activos** sobre el canvas en tiempo real. Cuando Claude está leyendo el nodo "Auth-RFC", aparece su avatar flotando junto al widget. Cuando GPT está editando una tarea, halo amarillo en el card. Cuando dos agentes tocan el mismo recurso, "soft-lock" visible (anillo conflicto).

Añade un panel lateral colapsable "Agent Activity" con scroll vertical: "🟣 Claude está leyendo Knowledge[node:42]", "🟢 Researcher ha guardado Learning[error]". Click en una línea → focus en el widget afectado.

**Por qué es viable:**
- Canvas WS ya broadcast eventos — añadir `agent.focus`/`agent.editing`.
- Agent Card (Idea 1) provee color/avatar.
- Z-index y posiciones de widgets ya están en estado global.

**Tecnologías:**
- **Yjs awareness** (opcional) o canal WS dedicado.
- **Framer Motion** para animar entrada/salida de cursores.
- Throttle 200ms para no saturar.

**Impacto esperado:**
El espacio de trabajo se siente **vivo**. Eliminas el miedo "¿qué está haciendo el agente ahora?". Onboarding de nuevos usuarios mucho más mágico.

**Inspiración:** [Redesigning AI Agent Interfaces](https://medium.com/agenticais/redesigning-ai-agent-interfaces-for-proactive-interaction-dc91d7d26676) ("agente y usuario colaboran transparentemente").

---

### Idea 5: Project Pulse — agente "Director" que sintetiza visión ejecutiva

**Nivel de creatividad:** ⭐⭐⭐ — Audaz
**Esfuerzo estimado:** 3-4 semanas — Medio/Alto

**La idea:**
Un widget `pulse` y un agente meta-observador (corriendo dentro de `elodyne-proactive` cada 15min) que **sintetiza el estado vital de cada proyecto** leyendo kanban + knowledge + learnings + git (vía terminal) + tool_calls. Output: 5 indicadores visuales tipo "vital signs":

- **🫀 Velocidad** — tareas done/semana vs trend
- **🌡️ Foco** — % de actividad concentrada en este proyecto vs dispersión
- **⚠️ Riesgo** — conflictos no resueltos + deadlines cerca + bloqueos
- **🧠 Madurez** — densidad del knowledge graph (nodos consolidados/edges)
- **💚 Momentum** — primera derivada — ¿está acelerando o estancado?

Cada indicador es clickable: expande a "¿por qué?" con 3 evidencias enlazadas (tarea X parada 5 días, nota Y sin update desde fecha, conflicto Z detectado). Botón "ask director" → chat focalizado solo en este proyecto.

**Por qué es viable:**
- Toda la data ya existe en SurrealDB.
- `elodyne-proactive::run_log.rs` da el patrón de cron job.
- LLM con prompt estructurado + JSON schema produce indicadores deterministas.

**Tecnologías:**
- **Anthropic structured outputs** o JSON schema mode.
- **D3 / nivo** para gauge charts pequeños.
- **Sparklines inline** (8 días de historia).

**Impacto esperado:**
El usuario abre Elodyne y en 5 segundos sabe **dónde está cada proyecto**. Es el feature que un freelancer/founder paga por sí solo. Diferenciador frente a Notion/Linear.

**Inspiración:** [AI KPI Dashboard Agent](https://www.businessplusai.com/blog/ai-kpi-dashboard-agent-executive-visibility-without-the-wait), patrón "lead agent" de [OneReach orchestration](https://onereach.ai/blog/mcp-multi-agent-ai-collaborative-intelligence/).

---

### Idea 6: Agent Squad — orquestador con sub-agentes especializados

**Nivel de creatividad:** ⭐⭐⭐ — Audaz
**Esfuerzo estimado:** 4-6 semanas — Alto

**La idea:**
Una nueva capa `elodyne-orchestrator` (crate) que implementa el patrón **lead agent + specialists**:

- **Lead** (Claude Sonnet) — recibe prompts del usuario, decide qué especialista invocar.
- **Researcher** (modelo barato, GPT-4o-mini) — solo tools de knowledge + web.
- **Coder** (Claude Code o modelo capaz) — solo tools de terminal + learnings.
- **Organizer** (Haiku) — solo tools de kanban + canvas.
- **Reviewer** — lee outputs de los demás y valida (loop checker).

Coordinación vía A2A (Agent Cards + task envelopes). Cada sub-agente en su propio thread con su MCP session. UI: widget "squad" muestra los 5 avatares con barras de progreso por tarea. Usuario puede pausar uno, asignarle más contexto, o "promover" su output.

**Por qué es viable:**
- Patrón ya validado en Anthropic, AutoGen, CrewAI.
- Cada specialist es una MCP session aislada — no necesitas reinventar transport.
- A2A es JSON sobre HTTP — tooling existente.

**Tecnologías:**
- **A2A Protocol SDK** (`a2aproject/A2A`).
- **Tokio JoinSet** para paralelismo.
- **SurrealDB transactions** para evitar race conditions en escrituras.

**Impacto esperado:**
Tareas complejas ("planifica el sprint, investiga las dependencias, crea las tarjetas") pasan de 10 min single-agent a 90s squad. Costo bajo (modelos baratos para roles simples). Resultado más auditable: cada decisión tiene un firmante.

**Inspiración:** [A2A + MCP Auth0 guide](https://auth0.com/blog/mcp-vs-a2a/), patrón hierárquico de [OneReach](https://onereach.ai/blog/mcp-multi-agent-ai-collaborative-intelligence/), ["Top 10 MCP Servers 2026"](https://medium.com/devops-ai-decoded/top-10-mcp-servers-for-ai-agent-orchestration-in-2026-78cdb38e9fba).

---

### Idea 7: Spatial Intent — el canvas como lenguaje declarativo

**Nivel de creatividad:** ⭐⭐⭐⭐ — Revolucionaria
**Esfuerzo estimado:** 1-2 meses — Alto

**La idea:**
El canvas hoy es solo *display*. Convertirlo en **interfaz de intención**: cuando el usuario agrupa físicamente tres tarjetas Kanban junto a una nota y abre el terminal cerca, el agente interpreta "voy a trabajar en este cluster ahora" y *automáticamente*:

- Activa "focus mode" (oscurece widgets fuera del cluster)
- Carga contexto relevante del knowledge graph en el chat
- Inicia un timer de sesión (`work_sessions` ya existe)
- Pre-corre los comandos típicos en terminal (`cd` al path del proyecto)
- Marca las tareas como `doing`

Reverso: cuando minimizas todo en zona derecha, agente entiende "estoy cerrando el día" y dispara consolidación + daily note + retrospectiva.

**Por qué es viable:**
- Canvas tiene posiciones (x,y,w,h) y zIndex en estado.
- Detección de clusters: DBSCAN sobre coordenadas (o GMM simple).
- Workflows ya están modelados en `elodyne-proactive`.

**Tecnologías:**
- **DBSCAN** o **K-means** sobre coords (`ml-kmeans` en JS).
- **Heuristic + LLM hybrid**: cluster → LLM interpreta intención.
- **Hooks system** existente para acciones programáticas.

**Impacto esperado:**
Re-define qué es una UI con IA. Pasa de "tipear comandos al chat" a "el espacio físico ES el comando". Story-worthy demo. Diferenciador inimitable a corto plazo.

**Inspiración:** Direct manipulation interfaces (Bret Victor), [Redesigning AI Agent Interfaces](https://medium.com/agenticais/redesigning-ai-agent-interfaces-for-proactive-interaction-dc91d7d26676) (proactive agentic UI).

---

### Idea 8: Federated Elodyne Mesh — agentes que cruzan instancias vía A2A

**Nivel de creatividad:** ⭐⭐⭐⭐ — Revolucionaria
**Esfuerzo estimado:** 2-3 meses — Alto

**La idea:**
Elodyne hasta hoy = un usuario, una máquina. Mesh = **mi Elodyne habla con el Elodyne de mi compañera vía A2A** (no compartiendo DB, sino agentes que se comunican como pares). Mi agente personal pregunta al de Marina "¿en qué tarea está bloqueada?" — su agente decide qué exponer (privacy aware), responde con un Task Card. Yo veo en mi canvas un widget colapsado "Marina: bloqueada por API X".

Variantes:
- **Team mesh**: 5 personas, cada una su Elodyne, los agentes coordinan stand-ups asíncronos automáticos.
- **Personal/Work split**: dos instancias del mismo usuario (laptop personal + work laptop) sincronizan vía agentes con políticas de qué cruza.
- **Vendor mesh**: un proveedor expone "agent endpoint" público — tu agente le pregunta status sin login.

**Por qué es viable:**
- A2A es exactamente esta capa (peer agents, capability discovery).
- Tauri permite distribuir como app instalable con red.
- SurrealDB permite local-first; nada cruza salvo lo que el agente decide compartir.

**Tecnologías:**
- **A2A Protocol** + Agent Cards públicos (mDNS local + HTTPS remoto).
- **Cap'n Proto / iroh** para conexiones P2P sin servidor central.
- **OPA / Cedar** para policies de compartición.

**Impacto esperado:**
Saltas de producto individual a **plataforma colaborativa con privacidad por diseño**. Mercado team de un orden de magnitud mayor. Posicionamiento "Linear/Notion centralizado" vs "Elodyne local-first federado" — narrativa fuerte.

**Inspiración:** [Google A2A announcement](https://developers.googleblog.com/en/a2a-a-new-era-of-agent-interoperability/), [Xcapit A2A 2026](https://www.xcapit.com/en/blog/agent-to-agent-protocols-mcp-a2a-2026).

---

### Idea 9: Living Knowledge Garden — agentes jardineros del grafo

**Nivel de creatividad:** ⭐⭐⭐⭐⭐ — Visionaria
**Esfuerzo estimado:** 3-6 meses — Muy Alto

**La idea:**
El knowledge graph hoy es estático: tú escribes, agentes consultan. Convertirlo en **organismo vivo** atendido por agentes-jardineros que corren continuamente con responsabilidades distintas:

- **🌱 Sembrador** — detecta gaps (entidades sin nodo, conceptos mencionados sin definir) y crea borradores `seed` con contexto web.
- **✂️ Podador** — encuentra nodos huérfanos / contradictorios / obsoletos, propone archivar (con razón).
- **🐝 Polinizador** — descubre relaciones implícitas entre nodos (similaridad semántica + co-ocurrencia temporal) y crea edges sugeridas.
- **🍃 Compostador** — consolida 5 notas similares → 1 concepto + redirects.
- **🔍 Vigía** — vigila salud del grafo (densidad, diámetro, comunidades) y avisa "tu cluster X se está fragmentando".

Visualización: el grafo se renderiza como **ecosistema orgánico** — nodos como esferas con halo, edges como hifas, "estaciones" (otoño = mucha consolidación, primavera = mucha creación). Métricas de salud animadas.

**Por qué es viable:**
- Toda la primitiva existe: vector search, conflict detection, consolidation, pattern mining (`elodyne-memory`).
- Cada jardinero es un trigger en `elodyne-proactive` — patrón ya implementado.
- WebGL para visualización orgánica (`react-force-graph`, `cosmograph`, o canvas custom).

**Tecnologías:**
- **Cosmograph.app** o **react-force-graph-3d** + shader custom.
- **Embeddings periódicos** (ya existen en `elodyne-memory`).
- **Graph community detection** (Louvain).

**Impacto esperado:**
Tu segundo cerebro **se cuida solo**. Eliminas la culpa típica de Obsidian/Roam ("tengo que limpiar mis notas"). Diferencial defensible: nadie más combina memoria semántica + agentes proactivos + canvas vivo.

**Inspiración:** [CA-MCP shared context memory](https://arxiv.org/html/2601.11595v2), Andy Matuschak working memory, conceptos de "tending the digital garden" + agentic.

---

## Matriz de Decisión

| Idea | Creatividad | Viabilidad | Impacto | Esfuerzo | Recomendación |
|------|-------------|------------|---------|----------|---------------|
| 1. Agent Card Registry | ⭐ | Alta | Medio (foundation!) | Bajo | **Quick win** |
| 2. Tool Call Replay | ⭐ | Alta | Alto | Bajo/Medio | **Quick win** |
| 3. MCP Subscriptions | ⭐⭐ | Alta | Muy Alto | Medio | **Priorizar** |
| 4. Live Agent Cursors | ⭐⭐ | Alta | Alto (UX) | Medio | **Priorizar** |
| 5. Project Pulse | ⭐⭐⭐ | Media-Alta | Muy Alto (comercial) | Medio/Alto | **Priorizar** |
| 6. Agent Squad | ⭐⭐⭐ | Media | Muy Alto | Alto | **Evaluar** |
| 7. Spatial Intent | ⭐⭐⭐⭐ | Media | Transformador | Alto | **Planificar** |
| 8. Federated Mesh | ⭐⭐⭐⭐ | Media-Baja | Transformador | Muy Alto | **Visión futura** |
| 9. Knowledge Garden | ⭐⭐⭐⭐⭐ | Baja-Media | Diferencial total | Muy Alto | **Visión futura** |

**Leyenda:**
- Quick win / Priorizar = Implementar pronto
- Evaluar = Evaluar en más detalle
- Planificar / Visión futura = Mantener en el radar para el futuro

---

## Recomendación

**Para empezar esta semana (quick wins):**
1. **Idea 1 (Agent Card)** — es prerequisito de casi todo. 3 días para una base sólida.
2. **Idea 2 (Tool Call Replay)** — el feature DevTools-like vende solo y depura todo lo que viene después.

**Para planificar este mes:**
3. **Idea 3 (MCP Subscriptions)** — el cambio arquitectónico de mayor ROI; ya tienes el motor (`elodyne-proactive`), falta exponerlo.
4. **Idea 5 (Project Pulse)** — el feature "wow" para enseñar el producto; 100% data que ya tienes.

**Para visión a 3-6 meses:**
5. **Idea 6 (Agent Squad)** después de que MCP subscriptions estabilicen.
6. **Idea 7 (Spatial Intent)** como bandera diferenciadora una vez que la base multi-agente esté.

---

## Consideraciones

**Riesgos a evaluar:**
- **Costo LLM** en ideas 5/6/9 — los agentes proactivos pueden quemar tokens. Mitigación: modelos baratos (Haiku 4.5) + cache agresivo + cron (no streaming).
- **Privacy en federated mesh (8)** — exponer agent endpoint sin ACL maduras es brecha grave. Mitigación: empezar con mDNS-only (LAN) antes de internet público.
- **Complejidad UX en spatial intent (7)** — auto-acciones inferidas pueden sentirse mágicas o invasivas. Mitigación: siempre mostrar "voy a hacer X — undo" con grace period 5s.

**Dependencias:**
- A2A SDK Rust no existe oficial (mayo 2026) — habría que portar el TS/Python o esperar. Workaround: implementar el subset (Agent Cards + Task envelope) directo.
- MCP subscriptions/triggers están en roadmap pero no en spec final — ir con custom extension primero.

**Validaciones recomendadas:**
- Antes de Squad (6): grabar 5 sesiones reales de single-agent y medir cuántos pasos serían paralelizables. Si <30%, no vale la pena.
- Antes de Pulse (5): mostrar mockup a 3 usuarios potenciales y preguntar "¿qué decisión tomarías mirando esto?". Si responden "ninguna", el indicador no sirve.

---

## Reflexión Final

Elodyne ya es raro de buena manera: pocos productos meten al agente IA *dentro* del canvas en lugar de relegarlo a un sidebar. Lo que abren estas ideas es el siguiente salto: del *"un agente dentro de mi canvas"* a *"un ecosistema de agentes especializados que se comunican entre sí, reaccionan a mis acciones, mantienen vivo mi conocimiento, y me dan visión ejecutiva sin que yo se la pida"*.

La oportunidad real no es "más tools MCP" — es **convertir el espacio en un sustrato vivo donde la inteligencia es ambiental, no demandada**. Las ideas 3, 5 y 7 juntas son ese pivot. Las 8 y 9 son la visión a largo: cuando los workspaces dejen de ser *aplicaciones que abro* y pasen a ser *organismos digitales que cohabito con mi equipo y mis agentes*.

El proyecto tiene la arquitectura correcta para llegar ahí. El reto no es técnico — es elegir qué tres cosas haces primero antes de que el mercado las commoditice.

---

## Sources

- [MCP & Multi-Agent AI: Building Collaborative Intelligence 2026 (OneReach)](https://onereach.ai/blog/mcp-multi-agent-ai-collaborative-intelligence/)
- [MCP's 2026 Roadmap (Tschopp)](https://tedt.org/MCPs-2026-Roadmap/)
- [Agent-to-Agent Protocols: MCP and A2A (Xcapit)](https://www.xcapit.com/en/blog/agent-to-agent-protocols-mcp-a2a-2026)
- [MCP vs A2A (Auth0)](https://auth0.com/blog/mcp-vs-a2a/)
- [Context-Aware MCP — CA-MCP (arXiv)](https://arxiv.org/html/2601.11595v2)
- [A2A Protocol official](https://a2a-protocol.org/latest/)
- [Announcing the Agent2Agent Protocol (Google)](https://developers.googleblog.com/en/a2a-a-new-era-of-agent-interoperability/)
- [Top 10 MCP Servers for AI Agent Orchestration (Medium)](https://medium.com/devops-ai-decoded/top-10-mcp-servers-for-ai-agent-orchestration-in-2026-78cdb38e9fba)
- [Redesigning AI Agent Interfaces (Medium)](https://medium.com/agenticais/redesigning-ai-agent-interfaces-for-proactive-interaction-dc91d7d26676)
- [AI KPI Dashboard Agent](https://www.businessplusai.com/blog/ai-kpi-dashboard-agent-executive-visibility-without-the-wait)
- [Microsoft AI Steering Committee Observability 2026](https://www.microsoft.com/en-us/microsoft-cloud/blog/2026/04/16/your-ai-steering-committees-2026-checklist-observability/)
- [MCP, A2A, ACP — Camunda](https://camunda.com/blog/2025/05/mcp-acp-a2a-growing-world-inter-agent-communication/)
