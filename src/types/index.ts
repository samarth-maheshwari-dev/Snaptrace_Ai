// Shared with the server so the API contract has one source of truth.
export type {
  Category, Claim, ClaimStatus, Descriptor, Item, ItemStatus, ItemType, Match, PublicItem, SessionUser,
} from '../../server/types';
import type { Claim, Item, ClaimStatus, PublicItem } from '../../server/types';

export interface ClaimWithItem extends Claim {
  item?: Item;
}

export interface MyClaim {
  id: string;
  status: ClaimStatus;
  created_at: string;
  item: PublicItem | null;
}

export interface AdminStats {
  total: number;
  openLost: number;
  openFound: number;
  pendingClaims: number;
  resolved: number;
  recoveryRate: number;
  postsLast7Days: { date: string; posted: number }[];
  byCategory: { name: string; value: number }[];
}

export interface AppNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  link?: string;
  read: boolean;
  created_at: string;
}

import type { HandoverMessage, HandoverMethod, HandoverStatus } from '../../server/types';
export type { HandoverMessage, HandoverMethod, HandoverStatus };

/** Handover as the browser sees it (no emails or account ids). */
export interface PublicHandover {
  id: string;
  claim_id: string;
  item_id: string;
  item_title: string;
  owner_name: string;
  finder_name: string;
  finder_has_account: boolean;
  method?: HandoverMethod;
  place?: string;
  meet_at?: string;
  proposed_by?: 'owner' | 'finder';
  status: HandoverStatus;
  owner_done: boolean;
  finder_done: boolean;
  messages: HandoverMessage[];
  created_at: string;
  updated_at: string;
  my_role: 'owner' | 'finder' | 'staff';
}
