import { registry } from "../canvas/registry/registry";
import { terminalDefinition }  from "./terminal";
import { noteDefinition }      from "./note";
import { settingsDefinition }  from "./settings";
registry.register(terminalDefinition);
registry.register(noteDefinition);
registry.register(settingsDefinition);
