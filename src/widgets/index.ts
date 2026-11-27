import { registry } from "../canvas/registry/registry";
import { terminalDefinition }  from "./terminal";
import { noteDefinition }      from "./note";
import { settingsDefinition }  from "./settings";
import { historyDefinition }   from "./history";
registry.register(terminalDefinition);
registry.register(noteDefinition);
registry.register(settingsDefinition);
registry.register(historyDefinition);
