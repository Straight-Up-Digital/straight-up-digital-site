export const rooms = [
  { slug: "riverview", photo: "room-1", name: "The Riverview Suite", rate: 2450, sleeps: 2, bed: "King bed", size: "42 m²", blurb: "Our largest room, with a private deck over the garden and a view down to the water.", feats: ["Private deck", "Walk-in shower and bath", "Coffee station", "Air conditioning"] },
  { slug: "loft", photo: "room-2", name: "The Beam Loft", rate: 1850, sleeps: 2, bed: "Queen bed", size: "34 m²", blurb: "Under the old timber beams, quiet and cosy, with a writing desk by the window.", feats: ["Exposed beams", "Writing desk", "Rain shower", "Tea and coffee"] },
  { slug: "four-poster", photo: "room-3", name: "The Courtyard Four-Poster", rate: 2250, sleeps: 2, bed: "Four-poster king", size: "40 m²", blurb: "French doors open to the courtyard. Romantic, light and very hard to leave.", feats: ["French doors to courtyard", "Four-poster bed", "Reading chair", "Bath and shower"] },
  { slug: "garden", photo: "room-4", name: "The Garden Family Room", rate: 2650, sleeps: 4, bed: "Queen bed + two singles", size: "48 m²", blurb: "Space for the whole family, with a separate sleeping nook and a view of the roses.", feats: ["Sleeps up to four", "Separate sleeping nook", "Bath and shower", "Child-friendly garden"] },
] as const;
export const money = (n: number) => "R" + n.toLocaleString("en-ZA");
export const base = "/demos/stay";
