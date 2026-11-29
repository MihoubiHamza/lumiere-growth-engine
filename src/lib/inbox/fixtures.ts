// Fictional example replies for the demo (made up; no real person wrote them).
// Kept free of server-only imports so the browser can use them too.
import type { ReplyCategory } from "@/generated/prisma/enums";

export const FAKE_REPLIES: Record<ReplyCategory, { label: string; body: string }> = {
  INTERESTED: {
    label: "Interested",
    body: "Hi, thanks for getting in touch. This sounds useful for us — we miss quite a few calls on busy Saturdays. Could you tell me more or set up a short call next week?",
  },
  QUESTION: {
    label: "Question",
    body: "Hello, how much does it cost per month, and does it work with the booking system we already use?",
  },
  OBJECTION: {
    label: "Objection",
    body: "Thanks, but I'm worried clients won't like talking to a robot. We pride ourselves on a personal touch.",
  },
  NOT_INTERESTED: {
    label: "Not interested",
    body: "Thanks for the email but we're happy with how we handle bookings at the moment.",
  },
  UNSUBSCRIBE: {
    label: "Unsubscribe",
    body: "Please remove me from your mailing list and don't contact us again.",
  },
  OUT_OF_OFFICE: {
    label: "Out of office",
    body: "Thank you for your email. The salon is closed for refurbishment until Monday 7 December. We'll reply when we're back.",
  },
  OTHER: {
    label: "Other",
    body: "Who gave you this address?",
  },
};
