// Online booking platforms used by UK salons, recognised by the host of a link
// or script on the salon's own website.
export interface BookingPlatform {
  name: string;
  hosts: string[];
}

export const BOOKING_PLATFORMS: BookingPlatform[] = [
  { name: "Fresha", hosts: ["fresha.com", "shedul.com"] },
  { name: "Treatwell", hosts: ["treatwell.co.uk", "treatwell.com", "widget.treatwell.co.uk"] },
  { name: "Booksy", hosts: ["booksy.com"] },
  { name: "Phorest", hosts: ["phorest.com", "phorest.me"] },
  { name: "Timely", hosts: ["gettimely.com", "timely.com"] },
  { name: "Setmore", hosts: ["setmore.com"] },
  { name: "Square Appointments", hosts: ["squareup.com", "square.site", "book.squareup.com"] },
  { name: "Vagaro", hosts: ["vagaro.com"] },
  { name: "Salonized", hosts: ["salonized.com"] },
  { name: "Booker", hosts: ["booker.com"] },
  { name: "Mindbody", hosts: ["mindbodyonline.com", "mindbody.io"] },
  { name: "SimplyBook.me", hosts: ["simplybook.me", "simplybook.it"] },
  { name: "Acuity Scheduling", hosts: ["acuityscheduling.com", "as.me"] },
  { name: "Calendly", hosts: ["calendly.com"] },
  { name: "Ovatu", hosts: ["ovatu.com"] },
  { name: "Boulevard", hosts: ["joinblvd.com", "blvd.co"] },
  { name: "Kitomba", hosts: ["kitomba.com"] },
  { name: "Salon Iris", hosts: ["saloniris.com"] },
  { name: "GlossGenius", hosts: ["glossgenius.com"] },
];

export function platformForUrl(rawUrl: string): BookingPlatform | null {
  let host: string;
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const p of BOOKING_PLATFORMS) {
    if (p.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return p;
  }
  return null;
}
