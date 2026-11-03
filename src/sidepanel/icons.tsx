/**
 * Side-panel icons: Lucide (lucide-preact, ISC), bundled locally — no icon font,
 * no remote asset (lint INV-3). The page cursor uses the same set's
 * "mouse-pointer-2" (src/engine/cursor.ts). Brand marks (logo.svg, the toolbar
 * icons) are not Lucide and stay as they are.
 */

import { ArrowUp, Copy, MapPin, Settings, X } from 'lucide-preact';

const STROKE = 1.8;

export const IconSettings = () => <Settings size={16} strokeWidth={STROKE} aria-hidden="true" />;
export const IconSend = () => <ArrowUp size={16} strokeWidth={STROKE} aria-hidden="true" />;
export const IconPin = () => <MapPin size={14} strokeWidth={STROKE} aria-hidden="true" />;
export const IconRecord = () => <span class="inline-block size-2 rounded-full bg-danger" aria-hidden="true" />;
export const IconCopy = () => <Copy size={14} strokeWidth={STROKE} aria-hidden="true" />;
export const IconClose = () => <X size={14} strokeWidth={STROKE} aria-hidden="true" />;
