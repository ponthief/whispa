// How long free text may be. Mirrors siLNt `helpers/textlimits.py`, which is the
// authority: the server refuses a value over its limit, these numbers stop the
// field accepting it in the first place. `check:limits` fails if the two files
// disagree, and if a field listed there loses its cap.
//
// Asked for 2026-12-14 (*"for Add partner on Tango there is no limit on how many
// chars one can enter for username… check the limit on the memo field and other
// free text entry fields"*).
//
// Prose only. An address, a descriptor, a PSBT and a seed phrase are bounded by
// their own formats, and a limit written for a name would cut one in half.

// An account's username. Registration refuses over 32 already.
export const USERNAME_MAX = 32;
// A wallet's title.
export const WALLET_TITLE_MAX = 40;
// A private label on a Tango/PayJoin partner, and a saved contact's name.
export const PARTNER_LABEL_MAX = 40;
// A label on a coin, a transaction, a labelled address or a descriptor.
export const LABEL_MAX = 60;
// A PayJoin invoice's memo. The Send memo (services/memo.ts) is 200 as well.
export const INVOICE_MEMO_MAX = 200;
// An email address (RFC 5321).
export const EMAIL_MAX = 254;
// A saved contact's recipient: an SP address is about 120 characters, a BitMail
// is name@domain with a domain of at most 253.
export const CONTACT_VALUE_MAX = 320;
// A Lightning address: 64 before the @, 253 after it.
export const LN_ADDRESS_MAX = 320;
