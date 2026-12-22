/**
 * What each trade's quote form asks. LOCKSTEP COPY of src/lib/trades.ts in the
 * contractor-site-kit repo, which also holds page wording that is left out here.
 * Ids, option values, labels and order must match it: the kit draws the form
 * from its copy and this Worker checks the answers against this one.
 */

export type TradeQuestion = {
  id: string;
  label: string;
  /** Value sent to the server, then the words the visitor reads. */
  options: readonly (readonly [value: string, label: string])[];
};

type Trade = { questions: readonly TradeQuestion[] };

const NOT_SURE = ["unsure", "Not sure"] as const;
const YES_NO = [["yes", "Yes"], ["no", "No"], NOT_SURE] as const;

export const TRADES = {
  fencing: {
    questions: [
      {
        id: "length",
        label: "About how much fence?",
        options: [
          ["lt50", "Under 50 ft"],
          ["50to100", "50 to 100 ft"],
          ["100to200", "100 to 200 ft"],
          ["gt200", "Over 200 ft"],
          NOT_SURE,
        ],
      },
      {
        id: "gates",
        label: "How many gates?",
        options: [
          ["0", "None"],
          ["1", "One"],
          ["2plus", "Two or more"],
          NOT_SURE,
        ],
      },
      {
        id: "removal",
        label: "Is there an old fence to remove?",
        options: YES_NO,
      },
    ],
  },
  tree: {
    questions: [
      {
        id: "count",
        label: "How many trees?",
        options: [
          ["1", "One"],
          ["2to3", "Two or three"],
          ["4plus", "Four or more"],
        ],
      },
      {
        id: "near",
        label: "What is it close to?",
        options: [
          ["house", "A house or shed"],
          ["wires", "Power lines"],
          ["open", "Nothing, open yard"],
          NOT_SURE,
        ],
      },
      {
        id: "access",
        label: "Can a truck reach it?",
        options: [
          ["yes", "Yes"],
          ["gate", "Only through a gate"],
          ["no", "No"],
          NOT_SURE,
        ],
      },
    ],
  },
  painting: {
    questions: [
      {
        id: "where",
        label: "What needs paint?",
        options: [
          ["inside", "Inside"],
          ["outside", "Outside"],
          ["both", "Both"],
        ],
      },
      {
        id: "size",
        label: "About how much?",
        options: [
          ["small", "One or two rooms"],
          ["medium", "Several rooms or one side"],
          ["whole", "Whole house"],
          NOT_SURE,
        ],
      },
      // Older paint may contain lead, which changes how the job is prepared.
      {
        id: "pre1978",
        label: "Was the house built before 1978?",
        options: YES_NO,
      },
    ],
  },
  remodeling: {
    questions: [
      {
        id: "room",
        label: "Which part of the house?",
        options: [
          ["kitchen", "Kitchen"],
          ["bath", "Bathroom"],
          ["addition", "Addition"],
          ["whole", "Whole house"],
          ["other", "Something else"],
        ],
      },
      {
        id: "plans",
        label: "Do you have plans or drawings?",
        options: [
          ["yes", "Yes"],
          ["some", "Some ideas"],
          ["no", "Not yet"],
        ],
      },
      {
        id: "budget",
        label: "Rough budget?",
        options: [
          ["lt10k", "Under $10,000"],
          ["10to30k", "$10,000 to $30,000"],
          ["gt30k", "Over $30,000"],
          NOT_SURE,
        ],
      },
    ],
  },
  landscaping: {
    questions: [
      {
        id: "kind",
        label: "One job or regular care?",
        options: [
          ["once", "One job"],
          ["regular", "Regular care"],
          ["both", "Both"],
        ],
      },
      {
        id: "size",
        label: "How big is the yard?",
        options: [
          ["small", "Small city lot"],
          ["medium", "Average yard"],
          ["large", "Half an acre or more"],
          NOT_SURE,
        ],
      },
      {
        id: "drainage",
        label: "Does water stand after rain?",
        options: YES_NO,
      },
    ],
  },
  plumbing: {
    questions: [
      {
        id: "problem",
        label: "What is going on?",
        options: [
          ["leak", "Leak"],
          ["clog", "Clog or slow drain"],
          ["nohot", "No hot water"],
          ["install", "New install"],
          ["other", "Something else"],
        ],
      },
      {
        id: "property",
        label: "What kind of property?",
        options: [
          ["house", "House"],
          ["unit", "Apartment or condo"],
          ["business", "Business"],
        ],
      },
      { id: "waterOff", label: "Is the water shut off now?", options: YES_NO },
    ],
  },
} as const satisfies Record<string, Trade>;

export type TradeId = keyof typeof TRADES;

export const trade = (id: TradeId): Trade => TRADES[id];
