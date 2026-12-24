/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  Building2,
  Users,
  CheckSquare,
  ClipboardCheck,
  Package,
  Wallet,
  FileText,
  Layers,
  Calendar,
  Briefcase,
  Compass,
  Bookmark,
} from 'lucide-react';
import { LibraryIconName } from '../types/database';

const ICON_MAP: Record<
  LibraryIconName,
  React.ComponentType<{ className?: string; style?: React.CSSProperties }>
> = {
  building: Building2,
  users: Users,
  checkSquare: CheckSquare,
  clipboard: ClipboardCheck,
  package: Package,
  wallet: Wallet,
  fileText: FileText,
  layers: Layers,
  calendar: Calendar,
  briefcase: Briefcase,
  compass: Compass,
  bookmark: Bookmark,
};

export const LIBRARY_ICON_OPTIONS: Array<{ name: LibraryIconName; label: string }> = [
  { name: 'layers', label: 'Layers' },
  { name: 'checkSquare', label: 'Tasks' },
  { name: 'users', label: 'People' },
  { name: 'building', label: 'Org' },
  { name: 'clipboard', label: 'Log' },
  { name: 'package', label: 'Assets' },
  { name: 'wallet', label: 'Finance' },
  { name: 'fileText', label: 'Notes' },
  { name: 'calendar', label: 'Events' },
  { name: 'briefcase', label: 'Projects' },
  { name: 'compass', label: 'Field' },
  { name: 'bookmark', label: 'Saved' },
];

export function LibraryIcon({
  name,
  className = 'w-4 h-4',
  style,
}: {
  name: LibraryIconName;
  className?: string;
  style?: React.CSSProperties;
}) {
  const Icon = ICON_MAP[name] || Layers;
  return <Icon className={className} style={style} />;
}
