// An XML or SOAP answer as plain data, so the same dot paths read JSON and XML (T-509): an element
// becomes its text when it has no child elements and no attributes, otherwise an object of its
// attributes and children by local name (namespace prefixes dropped); repeated children become a
// list. xmldom never loads external entities or DTDs; any XML error stops the parse.
import { DOMParser, onErrorStopParsing, type Element, type Node } from '@xmldom/xmldom';

const ELEMENT = 1;
const TEXT = 3;
const CDATA = 4;

function childElements(element: Element): Element[] {
  const children: Element[] = [];
  for (let index = 0; index < element.childNodes.length; index += 1) {
    const node: Node | null = element.childNodes.item(index);
    if (node?.nodeType === ELEMENT) children.push(node as Element);
  }
  return children;
}

function textOf(element: Element): string {
  let text = '';
  for (let index = 0; index < element.childNodes.length; index += 1) {
    const node = element.childNodes.item(index);
    if (node && (node.nodeType === TEXT || node.nodeType === CDATA)) text += node.nodeValue ?? '';
  }
  return text.trim();
}

function add(target: Record<string, unknown>, name: string, value: unknown) {
  const present = target[name];
  if (present === undefined) target[name] = value;
  else if (Array.isArray(present)) present.push(value);
  else target[name] = [present, value];
}

function valueOf(element: Element): unknown {
  const children = childElements(element);
  if (children.length === 0 && element.attributes.length === 0) return textOf(element);
  const value: Record<string, unknown> = {};
  for (let index = 0; index < element.attributes.length; index += 1) {
    const attribute = element.attributes.item(index);
    if (attribute && !attribute.name.startsWith('xmlns'))
      value[attribute.localName ?? attribute.name] = attribute.value;
  }
  for (const child of children) add(value, child.localName ?? child.nodeName, valueOf(child));
  return value;
}

/** The answer as `{ <root>: … }`; null when it is not well-formed XML. */
export function parseXml(text: string): unknown {
  try {
    const document = new DOMParser({ onError: onErrorStopParsing }).parseFromString(
      text,
      'text/xml',
    );
    const root = document.documentElement;
    if (!root) return null;
    return { [root.localName ?? root.nodeName]: valueOf(root) };
  } catch {
    return null;
  }
}
