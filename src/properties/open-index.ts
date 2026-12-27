/**
 * Open the project's index as a property code view, when there is one
 * (PROP-DOC, REQ-PROP-005). Only the exact project root is checked — a
 * command with no index here must never walk up to an unrelated one.
 */

import { isInitialized } from '../directory';
import { createIndexCodeView, type PropertyCodeView } from './code-view';

export interface OpenedCodeView {
  view: PropertyCodeView;
  close(): void;
}

export async function openIndexCodeView(projectRoot: string): Promise<OpenedCodeView | null> {
  if (!isInitialized(projectRoot)) return null;
  try {
    const { default: SpecShip } = await import('../index');
    const ss = await SpecShip.open(projectRoot);
    return { view: createIndexCodeView(ss), close: () => ss.close() };
  } catch {
    return null;
  }
}
