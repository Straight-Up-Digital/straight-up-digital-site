import { contact } from "./site";

export type DietTag = "V" | "VG" | "GF";
export type MenuCategoryKey =
  | "breakfast"
  | "small-plates"
  | "mains"
  | "desserts"
  | "drinks";

export interface MenuItem {
  id: string;
  category: MenuCategoryKey;
  name: string;
  description: string;
  price: string;
  tags: DietTag[];
  pairing: string;
  image: string;
  imageAlt: string;
}

export const mareaImages = {
  hero: "/images/art-directed/restaurant.webp",
  dish: "/images/art-directed/restaurant.webp",
  room: "/images/art-directed/guest-house.webp",
  coffee: "/images/art-directed/online-shop.webp",
  deck: "/images/art-directed/website-design.webp",
} as const;

export const mareaWhatsappBase = `https://wa.me/${contact.whatsappDigits}`;

export const mareaCategories: { key: MenuCategoryKey; label: string }[] = [
  { key: "breakfast", label: "Breakfast" },
  { key: "small-plates", label: "Small plates" },
  { key: "mains", label: "Mains & grill" },
  { key: "desserts", label: "Desserts" },
  { key: "drinks", label: "Drinks & cocktails" },
];

export const mareaMenuItems: MenuItem[] = [
  {
    id: "first-light-board",
    category: "breakfast",
    name: "First light board",
    description: "Sourdough, farm eggs, tomato jam, cultured butter",
    price: "R128",
    tags: ["V"],
    pairing: "A house flat white with orange zest",
    image: "/images/art-directed/online-shop.webp",
    imageAlt: "Morning table spread with warm artisanal details",
  },
  {
    id: "kowie-granola",
    category: "breakfast",
    name: "Kowie granola",
    description: "Toasted oats, rooibos pear, coconut yoghurt",
    price: "R92",
    tags: ["V", "VG"],
    pairing: "A citrus tonic with rosemary",
    image: "/images/art-directed/online-shop.webp",
    imageAlt: "Toasted oats and coastal morning bowl styling",
  },
  {
    id: "linefish-crudo",
    category: "small-plates",
    name: "Linefish crudo",
    description: "Citrus, coastal herbs, sea fennel",
    price: "R185",
    tags: ["GF"],
    pairing: "A cold glass of Chenin Blanc",
    image: "/images/art-directed/restaurant.webp",
    imageAlt: "Fresh coastal seafood plate with herbs and citrus",
  },
  {
    id: "ember-pumpkin",
    category: "small-plates",
    name: "Ember-roasted pumpkin",
    description: "Whipped goat cheese, pepitas, burnt honey",
    price: "R145",
    tags: ["V", "GF"],
    pairing: "A Marea spritz",
    image: "/images/art-directed/restaurant.webp",
    imageAlt: "Charred seasonal produce plated for sharing",
  },
  {
    id: "kowie-catch",
    category: "mains",
    name: "Kowie catch",
    description: "Charred lemon, green olive, shellfish butter",
    price: "R295",
    tags: ["GF"],
    pairing: "A crisp coastal sauvignon",
    image: "/images/art-directed/restaurant.webp",
    imageAlt: "Line-caught coastal fish dish from the pass",
  },
  {
    id: "herd-and-hearth",
    category: "mains",
    name: "Herd & hearth",
    description: "Dry-aged beef, smoked onion, café de Marea",
    price: "R340",
    tags: [],
    pairing: "A small pour of Cape red",
    image: "/images/art-directed/restaurant.webp",
    imageAlt: "Hearth-seared main plate with rich coastal garnish",
  },
  {
    id: "burnt-honey-pavlova",
    category: "desserts",
    name: "Burnt honey pavlova",
    description: "Seasonal fruit, vanilla cream, sea salt",
    price: "R110",
    tags: ["V", "GF"],
    pairing: "A short espresso, no sugar",
    image: "/images/art-directed/guest-house.webp",
    imageAlt: "Light dessert presentation in warm natural light",
  },
  {
    id: "salt-and-smoke",
    category: "drinks",
    name: "Salt & smoke",
    description: "Mezcal, sea buckthorn, lime, sea salt",
    price: "R135",
    tags: ["GF"],
    pairing: "Best with the linefish crudo",
    image: "/images/art-directed/website-design.webp",
    imageAlt: "Evening coastal drink presentation",
  },
  {
    id: "marea-spritz",
    category: "drinks",
    name: "Marea spritz",
    description: "Bergamot, prosecco, rosemary, bitter orange",
    price: "R115",
    tags: ["V"],
    pairing: "Best with ember-roasted pumpkin",
    image: "/images/art-directed/website-design.webp",
    imageAlt: "Chilled coastal aperitif spritz",
  },
  {
    id: "house-cold-brew",
    category: "drinks",
    name: "House cold brew",
    description: "Single origin, vanilla, oat milk",
    price: "R68",
    tags: ["VG"],
    pairing: "Best with Kowie granola",
    image: "/images/art-directed/online-shop.webp",
    imageAlt: "Slow-steeped coffee drink on a clean table",
  },
];

export function buildMareaWhatsAppUrl(customMessage?: string): string {
  const text =
    customMessage && customMessage.trim()
      ? customMessage.trim()
      : "Hi Straight Up Digital, I'm interested in this restaurant website demo.";
  return `${mareaWhatsappBase}?text=${encodeURIComponent(text)}`;
}
