// The CSV format for import and export (one shared definition).
export const LEAD_CSV_COLUMNS = [
  "name",
  "legal_name",
  "company_number",
  "category",
  "services",
  "booking_platform",
  "website",
  "website_status",
  "independence",
  "email",
  "email_kind",
  "phone",
  "country_code",
  "region",
  "city",
  "postcode",
  "address",
  "source_url",
  "discovered_at",
] as const;

export type LeadCsvColumn = (typeof LEAD_CSV_COLUMNS)[number];

/** Accepted alternative headers (lower-cased, spaces/dashes as underscores). */
export const HEADER_ALIASES: Record<string, LeadCsvColumn> = {
  business_name: "name",
  salon_name: "name",
  company_name: "legal_name",
  registered_name: "legal_name",
  crn: "company_number",
  companies_house_number: "company_number",
  type: "category",
  business_category: "category",
  booking_system: "booking_platform",
  website_url: "website",
  url: "website",
  site: "website",
  email_address: "email",
  telephone: "phone",
  phone_number: "phone",
  tel: "phone",
  country: "country_code",
  county: "region",
  town: "city",
  post_code: "postcode",
  zip: "postcode",
  address_line: "address",
  street: "address",
  source: "source_url",
  discovered: "discovered_at",
  date_found: "discovered_at",
};

export const CSV_TEMPLATE =
  "﻿" +
  LEAD_CSV_COLUMNS.join(",") +
  "\r\n" +
  [
    "Example Hair Studio",
    "Example Hair Studio Ltd",
    "ZZ000001",
    "HAIR_SALON",
    "Cuts; Colour; Blow-dry",
    "Example Booking",
    "https://example-hair.example.com",
    "WORKING",
    "INDEPENDENT",
    "info@example-hair.example.com",
    "GENERIC_BUSINESS",
    "07700 900123",
    "GB",
    "Greater Manchester",
    "Manchester",
    "M1 1AA",
    "1 Example Street",
    "https://example-hair.example.com/contact",
    "2026-11-01",
  ].join(",") +
  "\r\n";

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 2000;
