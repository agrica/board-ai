import { cloneElement, isValidElement, type ReactNode } from 'react';

/** ResponsiveContainer measures its parent, which is 0×0 in a DOM without layout: give charts a fixed size. */
export function SizedContainer({ children, height }: { children: ReactNode; height?: number | string }) {
  return isValidElement<{ width?: number; height?: number }>(children)
    ? cloneElement(children, { width: 480, height: typeof height === 'number' ? height : 240 })
    : null;
}
