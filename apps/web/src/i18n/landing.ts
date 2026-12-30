/**
 * The entry page's text. Kept apart from en.ts and ne.ts because those are also bundled into the
 * member portal, which has a size budget (ADR-0016) and never shows this page. The Nepali needs
 * a native speaker's review, like the rest (ADR-0013).
 */
import type { Locale } from "../lib/money.ts";

interface Step {
  title: string;
  text: string;
}

export interface LandingText {
  concept: string;
  conceptLong: string;
  nav: { problem: string; how: string; enter: string };
  title: string;
  lead: string;
  ctaDemo: string;
  ctaSignIn: string;
  ctaHow: string;
  slip: {
    label: string;
    entry: string;
    kind: string;
    witnesses: [string, string, string];
    signed: string;
    broken: string;
    good: string;
    bad: string;
    tamper: string;
    restore: string;
  };
  problemTitle: string;
  problemLead: string;
  facts: { figure: string; text: string; source: string; href: string }[];
  before: string;
  after: string;
  solves: { problem: string; answer: string }[];
  howTitle: string;
  steps: [Step, Step, Step];
  limitsTitle: string;
  limits: [Step, Step];
  limitsNote: string;
  about: string;
  code: string;
  caseStudy: string;
}

const NEPAL_NEWS =
  "https://english.nepalnews.com/s/explainers/nepals-cooperative-scam-billions-embezzled-lives-ruined-reforms-stalled/";
const LOHANI = "https://doi.org/10.3126/jaar.v12i1.85153";

const en: LandingText = {
  concept: "Concept project",
  conceptLong:
    "Saakshi is a concept project, built to showcase an idea. It is not a real service, no cooperative uses it, and every name and amount is made up.",
  nav: { problem: "What it solves", how: "How it works", enter: "Enter the app" },
  title: "A savings ledger that insiders can’t quietly rewrite",
  lead: "Savings cooperatives in Nepal keep their own books, so a dishonest insider can change them. Saakshi sends every transaction to three independent witnesses, and it counts only once two of them have signed.",
  ctaDemo: "Try the demo",
  ctaSignIn: "Go to sign in",
  ctaHow: "See how it works",
  slip: {
    label: "Example record",
    entry: "Entry 1,043",
    kind: "Deposit to savings",
    witnesses: ["Regulator", "Auditor", "Federation"],
    signed: "Signed",
    broken: "No match",
    good: "Three witnesses hold the same record.",
    bad: "Caught. The record no longer matches what the witnesses signed.",
    tamper: "Change this old record",
    restore: "Put it back",
  },
  problemTitle: "What it solves",
  problemLead:
    "When a cooperative fails, members often learn too late that the books were wrong. Four gaps make that possible, and Saakshi is designed to close them.",
  facts: [
    {
      figure: "60,000",
      text: "depositors, roughly, cannot get their savings back from failed cooperatives",
      source: "Nepal News",
      href: NEPAL_NEWS,
    },
    {
      figure: "Rs 11.68 billion",
      text: "in cooperative fraud recorded by police in 2023/24",
      source: "Lohani, 2025",
      href: LOHANI,
    },
  ],
  before: "The problem",
  after: "With Saakshi",
  solves: [
    {
      problem: "Old records can be changed after the fact.",
      answer:
        "Three outside organisations each keep a full copy. A changed record stops matching theirs and is refused.",
    },
    {
      problem: "One person can move a large sum alone.",
      answer:
        "A teller can pay out only small sums alone, up to Rs 1,00,000 a day. Larger ones need a manager, and the largest also need a board member and a 24-hour wait, so the regulator or auditor can stop them.",
    },
    {
      problem: "Loans to insiders stay hidden for years.",
      answer:
        "Declared related-party loans and unusually large ones are flagged to the regulator the moment they are proposed.",
    },
    {
      problem: "Members have to take the cooperative’s word.",
      answer:
        "A member scans a card, and their own browser checks the balance with two witnesses, even if the cooperative’s server is off.",
    },
  ],
  howTitle: "How it works",
  steps: [
    {
      title: "Staff sign",
      text: "Every deposit, withdrawal and approval is signed in the browser with that person’s own key.",
    },
    {
      title: "Witnesses check",
      text: "The regulator, auditor and federation each re-check the rules and the full history before they sign.",
    },
    {
      title: "Members verify",
      text: "Anyone holding a member card can confirm their balance. No account, app or wallet is needed.",
    },
  ],
  limitsTitle: "What it can’t do",
  limits: [
    {
      title: "See unrecorded cash",
      text: "If a teller takes cash and writes nothing down, there is no record to check.",
    },
    {
      title: "Stop everyone cheating together",
      text: "If every person who must approve a payment agrees to steal, it can go through.",
    },
  ],
  limitsNote:
    "It makes both easier to notice: members can check their own balance, and the regulator is alerted to large withdrawals.",
  about: "Independent portfolio work. Not affiliated with any regulator or cooperative.",
  code: "Source code",
  caseStudy: "Case study",
};

const ne: LandingText = {
  concept: "अवधारणा परियोजना",
  conceptLong:
    "साक्षी एउटा विचार देखाउन बनाइएको अवधारणा परियोजना हो। यो वास्तविक सेवा होइन, कुनै सहकारीले यो प्रयोग गर्दैन, र सबै नाम तथा रकम काल्पनिक हुन्।",
  nav: { problem: "के समाधान गर्छ", how: "कसरी काम गर्छ", enter: "एप खोल्नुहोस्" },
  title: "भित्रका मानिसले चुपचाप फेर्न नसक्ने बचत खाता",
  lead: "नेपालका बचत सहकारीले आफ्नो हिसाब आफैं राख्छन्, त्यसैले बेइमान व्यक्तिले त्यो बदल्न सक्छ। साक्षीले हरेक कारोबार तीन स्वतन्त्र साक्षीलाई पठाउँछ, र दुई जनाले हस्ताक्षर गरेपछि मात्र त्यो मान्य हुन्छ।",
  ctaDemo: "डेमो चलाउनुहोस्",
  ctaSignIn: "साइन इनमा जानुहोस्",
  ctaHow: "कसरी काम गर्छ हेर्नुहोस्",
  slip: {
    label: "उदाहरण प्रविष्टि",
    entry: "प्रविष्टि १,०४३",
    kind: "बचत खातामा जम्मा",
    witnesses: ["नियामक", "लेखापरीक्षक", "महासंघ"],
    signed: "हस्ताक्षर भयो",
    broken: "मिलेन",
    good: "तीनवटै साक्षीसँग एउटै प्रविष्टि छ।",
    bad: "पक्राउ पर्‍यो। यो प्रविष्टि साक्षीहरूले हस्ताक्षर गरेकोसँग मिल्दैन।",
    tamper: "यो पुरानो प्रविष्टि बदल्नुहोस्",
    restore: "पहिलेजस्तै बनाउनुहोस्",
  },
  problemTitle: "के समाधान गर्छ",
  problemLead:
    "सहकारी डुब्दा हिसाब गलत थियो भन्ने कुरा सदस्यले प्रायः ढिलो थाहा पाउँछन्। चार कमजोरीले यस्तो हुन दिन्छन्, र साक्षी तिनै बन्द गर्न बनाइएको हो।",
  facts: [
    {
      figure: "६०,०००",
      text: "जति बचतकर्ताले डुबेका सहकारीबाट आफ्नो बचत फिर्ता पाउन सकेका छैनन्",
      source: "Nepal News",
      href: NEPAL_NEWS,
    },
    {
      figure: "रु ११.६८ अर्ब",
      text: "बराबरको सहकारी ठगी प्रहरीले आर्थिक वर्ष २०२३/२४ मा दर्ता गर्‍यो",
      source: "Lohani, 2025",
      href: LOHANI,
    },
  ],
  before: "समस्या",
  after: "साक्षीसँग",
  solves: [
    {
      problem: "पुराना प्रविष्टि पछि बदल्न सकिन्छ।",
      answer:
        "बाहिरका तीन संस्थाले पूरा प्रतिलिपि राख्छन्। बदलिएको प्रविष्टि उनीहरूको प्रतिलिपिसँग मिल्दैन र अस्वीकार हुन्छ।",
    },
    {
      problem: "एकै जनाले ठूलो रकम निकाल्न सक्छ।",
      answer:
        "टेलरले एक्लै साना रकम मात्र, दिनमा रु १,००,००० सम्म, दिन सक्छन्। ठूलो निकासीलाई प्रबन्धक चाहिन्छ, र सबैभन्दा ठूलोलाई सञ्चालक समितिको सदस्य पनि। त्यसपछि २४ घण्टा पर्खनुपर्छ, ताकि नियामक वा लेखापरीक्षकले रोक्न सकून्।",
    },
    {
      problem: "भित्रका मानिसलाई दिएको ऋण वर्षौं लुक्छ।",
      answer: "घोषणा गरिएको नाता भएको वा असामान्य रूपमा ठूलो ऋण प्रस्ताव हुनासाथ नियामकलाई देखाइन्छ।",
    },
    {
      problem: "सदस्यले सहकारीको कुरा पत्याउनै पर्छ।",
      answer:
        "सदस्यले कार्ड स्क्यान गर्छन्, र उनकै ब्राउजरले दुई साक्षीसँग मौज्दात जाँच्छ, सहकारीको सर्भर बन्द भए पनि।",
    },
  ],
  howTitle: "कसरी काम गर्छ",
  steps: [
    {
      title: "कर्मचारीले हस्ताक्षर गर्छन्",
      text: "हरेक जम्मा, निकासी र स्वीकृति त्यही व्यक्तिको आफ्नै साँचोले ब्राउजरमा हस्ताक्षर हुन्छ।",
    },
    {
      title: "साक्षीले जाँच्छन्",
      text: "नियामक, लेखापरीक्षक र महासंघले हस्ताक्षर गर्नुअघि नियम र पूरा इतिहास आफैं जाँच्छन्।",
    },
    {
      title: "सदस्यले पुष्टि गर्छन्",
      text: "सदस्य कार्ड भएको जो कोहीले आफ्नो मौज्दात पुष्टि गर्न सक्छ। खाता, एप वा वालेट चाहिँदैन।",
    },
  ],
  limitsTitle: "के गर्न सक्दैन",
  limits: [
    {
      title: "नलेखिएको नगद देख्न",
      text: "टेलरले नगद लिएर केही नलेखेमा जाँच्ने अभिलेख नै हुँदैन।",
    },
    {
      title: "सबै मिलेर गरेको चोरी रोक्न",
      text: "भुक्तानी स्वीकृत गर्नुपर्ने सबै जना चोरी गर्न मिले भने त्यो भुक्तानी हुन सक्छ।",
    },
  ],
  limitsNote:
    "दुवैलाई थाहा पाउन भने सजिलो बनाउँछ: सदस्यले आफ्नो मौज्दात जाँच्न सक्छन्, र ठूलो निकासीबारे नियामकलाई सतर्क गराइन्छ।",
  about: "स्वतन्त्र पोर्टफोलियो काम। कुनै नियामक वा सहकारीसँग सम्बन्धित छैन।",
  code: "स्रोत कोड",
  caseStudy: "विस्तृत अध्ययन",
};

export const landing: Record<Locale, LandingText> = { en, ne };
