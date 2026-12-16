// One call to an admin-defined SMS panel (T-531). The guarded call moved to `@lavin/http` at its
// third use (T-509); the SMS names stay as aliases.
export {
  panelRequest,
  TemplateCallError as SmsPanelError,
  type TemplateCallOptions as PanelCallOptions,
} from '@lavin/http';
