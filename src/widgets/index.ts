import { registry } from "../canvas/registry/registry";
import { chatDefinition }      from "./chat";
import { memoryDefinition }    from "./memory";
import { sessionsDefinition }  from "./sessions";
import { kanbanDefinition }    from "./kanban";
import { settingsDefinition }  from "./settings";
import { dynamicDefinition }   from "./dynamic";
import { knowledgeDefinition } from "./knowledge";
import { voiceDefinition }     from "./voice";

registry.register(chatDefinition);
registry.register(memoryDefinition);
registry.register(sessionsDefinition);
registry.register(kanbanDefinition);
registry.register(settingsDefinition);
registry.register(dynamicDefinition);
registry.register(knowledgeDefinition);
registry.register(voiceDefinition);
