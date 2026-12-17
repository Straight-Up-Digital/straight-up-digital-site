export interface Step {
  number: string;
  title: string;
  client: string;
  we: string;
  /** Short version used on the home page rail. */
  short: string;
}

export const steps: Step[] = [
  {
    number: "01",
    title: "Tell us about your business",
    client:
      "Share your business name, website and what you want to improve. Two minutes is enough to start.",
    we: "Tell you what the audit covers and when you'll get it, in writing, before we start any work.",
    short: "You tell us what the business does and what is not working.",
  },
  {
    number: "02",
    title: "We check how you look online",
    client:
      "Nothing, really. We only use what's already public. If we need access to anything, we'll ask first.",
    we: "Go through your website, Google listing, social profiles, content, reviews and business details.",
    short: "We review what customers and search engines can actually see.",
  },
  {
    number: "03",
    title: "We find what's working and what isn't",
    client: "Nothing at this stage.",
    we: "Score each area we can confirm, and note what we couldn't instead of guessing.",
    short: "We score what we can confirm and flag what we can't.",
  },
  {
    number: "04",
    title: "You get a clear report",
    client: "Read it in your own time, in plain English.",
    we: "Explain what we found and how sure we are, then walk you through what to do first.",
    short: "You get a plain report with the next actions in order.",
  },
  {
    number: "05",
    title: "We help you fix things",
    client: "Choose what to fix first and who does the work.",
    we: "Do the fixes ourselves, or guide your team and suppliers through them.",
    short: "We do the work, or guide the people who do.",
  },
  {
    number: "06",
    title: "We stay on if you want us",
    client: "Decide if ongoing help is worth it to you.",
    we: "Keep your online presence up to date as your business changes.",
    short: "Ongoing help only if you want it.",
  },
];
