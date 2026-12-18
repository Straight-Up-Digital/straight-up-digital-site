export const base = "/demos/shop";
export const money = (n: number) => "R" + n.toLocaleString("en-ZA");
export const products = [
  { id: "house-blend", name: "House Blend, 250 g", cat: "Coffee", price: 98, photo: "product-coffee-bag", note: "Chocolate, toasted nut and a little orange. Our everyday coffee.", detail: "Roasted to order every Tuesday and Friday. Whole bean or ground for filter, plunger or espresso." },
  { id: "beans-origin", name: "Single-Origin Beans, 500 g", cat: "Coffee", price: 189, photo: "product-beans", note: "Bright and fruity, from a high-altitude farm. Best as filter.", detail: "Small-lot beans, roasted light to keep the fruit. Tasting notes: red berry, honey, black tea." },
  { id: "honey", name: "Raw Karoo Honey, 350 g", cat: "Pantry", price: 110, photo: "product-honey", note: "Unheated, unfiltered and gloriously sticky.", detail: "From a family apiary near Bathurst. Spread it, stir it, or eat it off the spoon." },
  { id: "rusks", name: "Buttermilk Rusks, 500 g", cat: "Pantry", price: 85, photo: "product-rusks", note: "Baked in small batches. Built for dunking.", detail: "Made with buttermilk and a hint of aniseed. Keep them in a tin, if they last that long." },
  { id: "mug", name: "Speckled Stoneware Mug", cat: "Homeware", price: 145, photo: "product-mug", note: "Hand-glazed, 300 ml, dishwasher safe.", detail: "Made by a potter in Grahamstown. Every mug is slightly different." },
  { id: "gift-box", name: "The Morning Box", cat: "Gifts", price: 495, photo: "product-gift-box", note: "House Blend, honey, rusks and a mug in a gift box.", detail: "Everything for a good morning, wrapped and ready to give. Add a note at checkout." },
] as const;
export const cats = ["All", "Coffee", "Pantry", "Homeware", "Gifts"] as const;
