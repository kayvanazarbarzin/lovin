// dmn-moddle 12 ships no types for its entry point; this declares the calls Lavin uses.
declare module 'dmn-moddle' {
  interface Moddle {
    create(type: string, attributes?: Record<string, unknown>): Record<string, unknown>;
    toXML(element: unknown, options?: { format?: boolean }): Promise<{ xml: string }>;
    fromXML(xml: string, type?: string): Promise<{ rootElement: unknown; warnings: unknown[] }>;
  }
  export function DmnModdle(packages?: Record<string, unknown>): Moddle;
}
