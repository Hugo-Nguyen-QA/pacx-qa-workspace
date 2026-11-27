declare const THREE: any;
declare module 'three';
declare module 'three/addons/*';

interface Window {
  [key: string]: any;
}

interface HTMLElement {
  value?: any;
  checked?: boolean;
  type?: string;
  options?: any;
  selectedIndex?: number;
  disabled?: boolean;
  files?: any;
  open?: boolean;
  __o?: any;
  __h?: any;
}

interface Element {
  hidden?: boolean;
  value?: any;
  checked?: boolean;
  disabled?: boolean;
  open?: boolean;
  style?: CSSStyleDeclaration;
  focus?(): void;
}

interface EventTarget {
  closest?(selector: string): HTMLElement | null;
  value?: any;
  checked?: boolean;
  id?: string;
  tagName?: string;
  classList?: DOMTokenList;
  textContent?: string | null;
  getAttribute?(qualifiedName: string): string | null;
}

interface Event {
  detail?: any;
}
