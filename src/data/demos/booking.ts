export const base = "/demos/booking";
export const money = (n: number) => "R" + n.toLocaleString("en-ZA");
export const services = [
  { id: "cut", name: "Cut and finish", mins: 60, price: 420, photo: "service-1", blurb: "A consultation, wash, cut and blow-dry. Walk out ready for anything." },
  { id: "colour", name: "Colour and foils", mins: 150, price: 1450, photo: "service-2", blurb: "Balayage, highlights and all-over colour, with a toner and a treatment." },
  { id: "beard", name: "Beard and grooming", mins: 30, price: 220, photo: "service-3", blurb: "Hot towel, clipper and razor work, shaped to suit your face." },
  { id: "treat", name: "Treatments", mins: 45, price: 380, photo: "hero", blurb: "Deep-conditioning and scalp treatments to bring damaged hair back." },
] as const;
export const team = [
  { id: "anna", name: "Anna", role: "Creative director", photo: "team-1", spec: "Colour and cutting", bio: "Eighteen years behind the chair. Anna trained in Cape Town and London and still gets nervous before a big transformation." },
  { id: "marco", name: "Marco", role: "Senior barber", photo: "team-2", spec: "Cuts and beards", bio: "Precision fades, classic cuts and the best hot-towel shave on the Sunshine Coast." },
  { id: "naledi", name: "Naledi", role: "Colour specialist", photo: "team-3", spec: "Colour, braids and natural hair", bio: "Naledi loves textured hair and creative colour, and she will absolutely talk you out of a bad idea." },
] as const;
