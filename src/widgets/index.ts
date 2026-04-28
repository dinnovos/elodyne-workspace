import { registry } from "../canvas/registry/registry";
import { chatDefinition }      from "./chat";
import { sessionsDefinition }  from "./sessions";
import { kanbanDefinition }    from "./kanban";
import { settingsDefinition }  from "./settings";
import { dynamicDefinition }   from "./dynamic";
import { knowledgeDefinition } from "./knowledge";
import { learningsDefinition } from "./learnings";
import { projectsDefinition }  from "./projects";

registry.register(chatDefinition);
registry.register(sessionsDefinition);
registry.register(kanbanDefinition);
registry.register(settingsDefinition);
registry.register(dynamicDefinition);
registry.register(knowledgeDefinition);
registry.register(learningsDefinition);
registry.register(projectsDefinition);
