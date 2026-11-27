// bpmn-moddle 10 ships element types under `bpmn-moddle/types` but none for its entry point;
// this declares the calls Lavin uses.
declare module 'bpmn-moddle' {
  export class BpmnModdle {
    constructor(packages?: Record<string, unknown>);
    create(type: string, attributes?: Record<string, unknown>): Record<string, unknown>;
    createAny(
      name: string,
      namespace: string,
      properties?: Record<string, unknown>,
    ): Record<string, unknown>;
    toXML(element: unknown, options?: { format?: boolean }): Promise<{ xml: string }>;
    fromXML(xml: string): Promise<{ rootElement: unknown; warnings: unknown[] }>;
  }
}
