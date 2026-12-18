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
  hero: "/demo-photos/restaurant/table-for-two-1600.webp",
  dish: "/demo-photos/restaurant/dish-1-1600.webp",
  room: "/demo-photos/restaurant/guests-1600.webp",
  coffee: "/demo-photos/restaurant/coffee-section-1600.webp",
  deck: "/demo-photos/restaurant/produce-1600.webp",
  chef: "/demo-photos/restaurant/chef-1600.webp",
  barista: "/demo-photos/restaurant/barista-1600.webp",
} as const;

export const mareaWhatsappBase = `https://wa.me/${contact.whatsappDigits}`;

export const mareaCategories: { key: MenuCategoryKey; label: string }[] = [
  { key: "breakfast", label: "Breakfast" },
  { key: "small-plates", label: "Small plates" },
  { key: "mains", label: "Mains & grill" },
  { key: "desserts", label: "Desserts" },
  { key: "drinks", label: "Coffee & drinks" },
];

export const mareaMenuItems: MenuItem[] = [
  {
    id: "shakshuka",
    category: "breakfast",
    name: "Marea shakshuka",
    description: "Baked farm eggs, spiced tomato, feta, grilled sourdough",
    price: "R118",
    tags: ["V"],
    pairing: "A house flat white",
    image: "/demo-photos/restaurant/dish-1-800.webp",
    imageAlt: "Baked eggs in spiced tomato sauce with toast",
  },
  {
    id: "buttermilk-pancakes",
    category: "breakfast",
    name: "Buttermilk pancakes",
    description: "Stacked high, with seasonal berries, cream and maple",
    price: "R96",
    tags: ["V"],
    pairing: "A cold brew over ice",
    image: "/demo-photos/restaurant/dish-2-800.webp",
    imageAlt: "Stack of pancakes with berries and syrup",
  },
  {
    id: "chicken-salad",
    category: "small-plates",
    name: "Grilled chicken salad",
    description: "Charred chicken, garden leaves, avocado, lemon dressing",
    price: "R135",
    tags: ["GF"],
    pairing: "A glass of crisp Chenin Blanc",
    image: "/demo-photos/restaurant/dish-4-800.webp",
    imageAlt: "Grilled chicken salad with fresh leaves",
  },
  {
    id: "marea-burger",
    category: "mains",
    name: "Marea burger",
    description: "Dry-aged beef, cheddar, pickles, brioche bun, hand-cut chips",
    price: "R158",
    tags: [],
    pairing: "A cold local lager",
    image: "/demo-photos/restaurant/dish-3-800.webp",
    imageAlt: "Burger with a side of chips",
  },
  {
    id: "house-pasta",
    category: "mains",
    name: "Slow tomato pasta",
    description: "Fresh pasta, slow-cooked tomato, basil, parmesan",
    price: "R142",
    tags: ["V"],
    pairing: "A small glass of Cape red",
    image: "/demo-photos/restaurant/dish-5-800.webp",
    imageAlt: "Bowl of pasta with tomato sauce and basil",
  },
  {
    id: "chocolate-cake",
    category: "desserts",
    name: "Dark chocolate cake",
    description: "Rich chocolate cake, salted caramel, a short espresso on the side",
    price: "R98",
    tags: ["V"],
    pairing: "A short espresso, no sugar",
    image: "/demo-photos/restaurant/dish-6-800.webp",
    imageAlt: "Slice of chocolate cake with a cup of coffee",
  },
  {
    id: "flat-white",
    category: "drinks",
    name: "House flat white",
    description: "Our own roast, silky milk, poured to order",
    price: "R42",
    tags: ["V"],
    pairing: "Best with the chocolate cake",
    image: "/demo-photos/restaurant/barista-800.webp",
    imageAlt: "Barista pouring a flat white",
  },
  {
    id: "cold-brew",
    category: "drinks",
    name: "House cold brew",
    description: "Single origin, vanilla, oat milk",
    price: "R68",
    tags: ["VG"],
    pairing: "Best with the buttermilk pancakes",
    image: "/demo-photos/restaurant/coffee-section-800.webp",
    imageAlt: "Cold brew coffee on a cafe table",
  },
];

export function buildMareaWhatsAppUrl(customMessage?: string): string {
  const text =
    customMessage && customMessage.trim()
      ? customMessage.trim()
      : "Hi Straight Up Digital, I'm interested in this restaurant website demo.";
  return `${mareaWhatsappBase}?text=${encodeURIComponent(text)}`;
}
