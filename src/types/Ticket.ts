export type CollectionDateConfirmation = {
  collection_business_date: string;
  collection_date_reason: string;
};

export type PaymentCollection = Partial<CollectionDateConfirmation> & { split_expected_balance?: number };

export type PaymentType = "cash" | "card" | "paypay" | "other";

export type Payment = {
  type: PaymentType;
  paid_at: number;
  reference?: string;
  refunded_at?: number | null;
  amount?: number;
};

export type CheckRevision = string;
export type SplitCheckBody = {
  items: { item_id: number; quantity: number }[];
  guest_count: number;
  waived_cover_count: number;
  returning_guest_count: number;
  expected_revision: CheckRevision;
};
export type CombineCheckBody = {
  source_ticket_id: number;
  expected_revision: CheckRevision;
  source_expected_revision: CheckRevision;
};
export type CheckChange =
  | { kind: "split"; body: SplitCheckBody }
  | { kind: "combine"; body: CombineCheckBody };

export type Ticket = {
  checkRevision?: CheckRevision;
  canRearrangeChecks?: boolean;
  // Consumed check retained for audit, not a customer cancellation.
  combinedIntoTicketId?: number | null;
  id: number;
  name: string;

  status: "open" | "paid" | "cancelled";

  items: {
    id: number;
    type: "cover" | "menu";

    menu_item_id?: number | null;
    staff_drink?: boolean;
  guest_recipient_id?: number | null;
    staff_id?: number | null;
    staff_name?: string;
    drink_name?: string;
    price_key?: string;
    price_override?: boolean;

    name: string;
    unit_price: number;
    quantity: number;
    subtotal: number;
  }[];

  created_at: number;
  updated_at: number;
  cancelled_at: number | null;
  created_by: string | null;
  shiftId: number | null;

  payment: Payment | null;
  guestCount?: number;
  waivedCoverCount?: number;
  coverChargePerPerson?: number;
  // The merged backend #91 supplies historical payments and return references.
  returningGuestCount?: number;
  returningFromTicketId?: number | null;
  amountPaid?: number;
  balanceDue?: number;
  coverAdjustedBy?: string | null;
  coverAdjustmentReason?: string | null;
  serverTotal?: number;
  serviceCompletedAt?: number | null;
  serviceStatus?: "active" | "completed" | "cancelled";
  settlementStatus?: "not_due" | "outstanding" | "partially_paid" | "settled" | "written_off" | "cancelled";
  serviceBusinessDate?: string | null;
  unpaidReason?: string | null;
  unpaidNote?: string | null;
  followUpDate?: string | null;
  deferredAt?: number | null;
  deferredBy?: string | null;
  writtenOffAmount?: number;
  writeOffs?: { amount: number; reason: string; written_off_at: number; written_off_by: string }[];
  receivableHistory?: { type: string; amount: number | null; balance_after: number; reason: string | null; actor: string; actor_user_id?: number | null; note?: string | null; created_at: number }[];
  payments?: {
    id?: number;
    type: PaymentType;
    amount: number;
    paid_at: number;
    recorded_at?: number;
    collection_business_date?: string | null;
    collection_shift_id?: number | null;
    collected_by?: string | null;
    split_checkout?: boolean;
    voided_at?: number | null;
    voided_by?: string | null;
    void_reason?: string | null;
    revenue_share_business_date?: string | null;
  }[];
};


// Existing staff IDs and no-login, shift-scoped guest IDs are different identities.
export type StaffDrinkRecipient = number | { guestRecipientId: number; requestKey: string };
