export type MahfilStatus = "UPCOMING" | "ONGOING" | "COMPLETED" | "ARCHIVED";

export interface MahfilSpeaker {
  id: string;
  name: string;
  title?: string;
  designation?: string;
  topic?: string;
  date?: string;
  time_slot?: string;
  phone?: string;
  agreed_hadia?: number;
  paid_hadia?: number;
  status?: "CONFIRMED" | "INVITED" | "DECLINED" | "COMPLETED";
  notes?: string;
}

export interface MahfilReceiptBook {
  id: string;
  // --- ১. রশিদ সংক্রান্ত ফিল্ড (Receipt Details) ---
  book_no: string;
  category: string;
  page_from: number;
  page_to: number;
  total_pages: number;
  rate_per_page?: number;
  expected_amount?: number;
  receipt_type?: string;

  // --- ২. বিতরণ সংক্রান্ত ফিল্ড (Distribution Details) ---
  is_distributed?: boolean;
  issued_to_name: string;
  issued_to_type: "উস্তাদ" | "ছাত্র" | "কমিটি সদস্য" | "মুহিব্বিন/স্বেচ্ছাসেবক" | "প্রতিনিধি";
  issued_to_phone?: string;
  issued_to_jamath?: string;
  issued_to_area?: string;
  issued_date: string;
  distributed_pages?: number;
  issued_by?: string;

  // --- ৩. জমা সংক্রান্ত ফিল্ড (Deposit Details) ---
  is_deposited?: boolean;
  return_date?: string;
  used_pages?: number;
  returned_pages?: number;
  remaining_pages?: number; // স্টকে অবশিষ্ট পাতা সংখ্যা
  current_page_from?: number; // বর্তমান অব্যবহৃত পাতার শুরুর ক্রম
  total_collected: number;
  payment_method?: string;
  deposit_voucher_no?: string;
  received_by?: string;
  due_amount?: number;
  status: "ISSUED" | "PARTIALLY_RETURNED" | "RETURNED" | "OVERDUE" | "IN_STOCK" | "COMPLETED";
  notes?: string;
  deposit_history?: {
    id: string;
    date: string;
    collector_name: string;
    collector_type?: string;
    collector_phone?: string;
    used_pages: number;
    returned_pages_to_stock: number;
    amount: number;
    payment_method?: string;
    deposit_voucher_no?: string;
    received_by?: string;
    notes?: string;
  }[];
}

export interface MahfilTransaction {
  id: string;
  mahfil_id: string;
  type: "INCOME" | "EXPENSE";
  category: string;
  amount: number;
  description: string;
  date: string;
  receipt_no?: string;
  paid_to_or_received_from?: string;
  payment_method: "Cash" | "bKash" | "Nagad" | "Bank" | "Other";
  voucher_no?: string;
}

export interface MahfilSettlement {
  id: string;
  mahfil_id: string;
  settlement_type: "SURPLUS_DEPOSIT" | "DEFICIT_COVER"; // উদ্বৃত্ত জমা (Surplus) | ঘাটতি পূরণ (Deficit Cover)
  amount: number;
  fund_id: string;
  fund_name: string;
  settlement_date: string;
  payment_method: "Cash" | "bKash" | "Nagad" | "Bank" | "Other";
  accounting_voucher_no: string; // স্বয়ংক্রিয় তৈরি ভাউচার নং
  accounting_record_id?: string; // donations or expenses record id
  mahfil_txn_id?: string; // associated transaction inside mahfil
  notes?: string;
  created_at: string;
}

export interface Mahfil {
  id: string;
  madrasa_id: string;
  title: string;
  year: string;
  hijri_year?: string;
  start_date: string;
  end_date: string;
  venue: string;
  president?: string;
  host?: string;
  target_budget?: number;
  speakers: MahfilSpeaker[];
  receipt_books: MahfilReceiptBook[];
  transactions: MahfilTransaction[];
  status: MahfilStatus;
  settlement?: MahfilSettlement;
  settlements?: MahfilSettlement[];
  notes?: string;
  created_at: string;
  updated_at: string;
}

// -------------------------------------------------------------
// Donors & Life Members
// -------------------------------------------------------------
export type DonorMemberType =
  | "LIFE_MEMBER"
  | "MONTHLY_DONOR"
  | "ANNUAL_DONOR"
  | "WELL_WISHER"
  | "MONTHLY"
  | "YEARLY"
  | "ONETIME";

export interface LifeMemberDonor {
  id: string;
  madrasa_id: string;
  member_no: string;
  name: string;
  father_name?: string;
  phone: string;
  email?: string;
  address: string;
  occupation?: string;
  blood_group?: string;
  member_type: DonorMemberType;
  membership_type?: DonorMemberType;
  pledge_amount: number;
  committed_amount?: number;
  total_donated?: number;
  preferred_fund: string;
  collection_day?: number;
  payment_method?: string;
  account_or_trx_no?: string;
  join_date: string;
  joined_date?: string;
  status: "ACTIVE" | "INACTIVE";
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface DonorSubscriptionPayment {
  status?: 'COMPLETED'|'VOID';
  category?:string;
  accounting_record_id?: string; // relational voucher ID on new postings
  fund_id?: string; // absent only on historical records
  id: string;
  donor_id: string;
  donor_name?: string;
  month: string;
  amount: number;
  payment_date?: string;
  date?: string;
  payment_method: string;
  trx_id?: string;
  receipt_no: string;
  fund_name?: string;
  fund_category?: string;
  notes?: string;
  collected_by?: string;
  collector_name?: string;
  created_at?: string;
}

// -------------------------------------------------------------
// Qurbani Leather & Collection Boxes
// -------------------------------------------------------------
export type LeatherType = "COW" | "GOAT" | "BUFFALO" | "SHEEP" | "গরু" | "ছাগল" | "মহিষ" | "ভেড়া";

export interface QurbaniLeatherRecord {
  transport_operator_id?:string;
  transport_method?:string;
  payment_method?:string;
  accounting_record_id?: string; // relational voucher ID on new postings
  fund_id?: string; // absent only on historical records
  id: string;
  madrasa_id: string;
  year: string;
  hijri_year?: string;
  leather_type: LeatherType;
  type?: LeatherType;
  quantity: number;
  area_team?: string;
  buyer_name: string;
  buyer_phone?: string;
  rate_per_unit: number;
  rate_per_piece?: number;
  total_sale_price: number;
  total_sale_amount?: number;
  received_amount: number;
  paid_amount?: number;
  due_amount: number;
  transport_labour_cost: number;
  transport_labor_cost?: number;
  net_profit: number;
  collection_date: string;
  date?: string;
  sale_date?: string;
  fund_name?: string;
  target_fund?: string;
  receipt_no?: string;
  payment_status: "PAID" | "PARTIAL" | "DUE";
  notes?: string;
  created_at: string;
}

export interface DonationBox {
  id: string;
  madrasa_id: string;
  box_code: string;
  location_name: string;
  area: string;
  contact_person: string;
  responsible_person?: string;
  phone: string;
  responsible_phone?: string;
  install_date: string;
  installation_date?: string;
  status: "ACTIVE" | "INACTIVE";
  last_collection_date?: string;
  last_opened_date?: string;
  total_collected_lifetime: number;
  total_collected?: number;
  collection_logs?: DonationBoxCollectionLog[];
  fund_name?: string;
  notes?: string;
  created_at: string;
}

export interface DonationBoxCollectionLog {
  accounting_record_id?: string; // relational voucher ID on new postings
  fund_id?: string; // absent only on historical records
  id: string;
  box_id: string;
  box_code?: string;
  location_name?: string;
  collection_date?: string;
  date?: string;
  amount: number;
  fund_name?: string;
  collector_name?: string;
  witness_name?: string;
  witnesses?: string;
  receipt_no?: string;
  notes?: string;
  created_at?: string;
}

// -------------------------------------------------------------
// Online Donations & Settings
// -------------------------------------------------------------
export interface OnlineDonationSettings {
  bkash_number: string;
  bkash_type: "Merchant" | "Personal" | "Agent";
  nagad_number: string;
  nagad_type: "Personal" | "Merchant";
  rocket_number: string;
  rocket_type: "Personal" | "Merchant";
  bank_name: string;
  bank_branch: string;
  bank_account_name: string;
  bank_account_no: string;
  bank_routing_no: string;
  gateway_enabled: boolean;
  gateway_provider?: string;
  active_gateways?: string[];
  instructions?: string;
  updated_at?: string;
}

export const DEFAULT_ONLINE_DONATION_SETTINGS: OnlineDonationSettings = {
  bkash_number: "",
  bkash_type: "Merchant",
  nagad_number: "",
  nagad_type: "Personal",
  rocket_number: "",
  rocket_type: "Personal",
  bank_name: "",
  bank_branch: "",
  bank_account_name: "",
  bank_account_no: "",
  bank_routing_no: "",
  gateway_enabled: false,
  gateway_provider: "SSLCOMMERZ",
  active_gateways: [],
  instructions:
    "মাদ্রাসা কর্তৃপক্ষের নির্ধারিত অফিসিয়াল অ্যাকাউন্টে অনুদান পাঠিয়ে ট্রানজেকশন আইডি (TrxID) সাবমিট করুন অথবা সক্রিয় গেটওয়ের মাধ্যমে পরিশোধ করুন।",
};

export interface OnlineDonation {
  accounting_record_id?: string; // relational voucher ID on new postings
  fund_id?: string; // absent only on historical records
  submitted_by_user_id?: string; // server-recorded submitter for maker-checker verification
  sslcommerz_scope?: string; // merchant/mode scope bound at checkout initiation
  id: string;
  madrasa_id: string;
  donor_name: string;
  phone: string;
  donor_phone?: string;
  email?: string;
  donor_email?: string;
  country?: string;
  address?: string;
  fund_category: string;
  amount: number;
  payment_method: "bKash" | "Nagad" | "Rocket" | "Bank" | "Online Gateway" | "Other" | string;
  trx_id: string;
  donation_date: string;
  date?: string;
  receipt_no: string;
  status: "VERIFIED" | "PENDING" | "REJECTED";
  is_gateway?: boolean;
  gateway_provider?: string;
  message?: string;
  notes?: string;
  is_anonymous?: boolean;
  verified_by?: string;
  verified_at?: string;
  created_at: string;
}

// Aliases for compatibility
export type Donor = LifeMemberDonor;
export type DonorPayment = DonorSubscriptionPayment;
export type QurbaniLeatherBatch = QurbaniLeatherRecord;
export type CollectionBox = DonationBox;
export type BoxCollectionLog = DonationBoxCollectionLog;
