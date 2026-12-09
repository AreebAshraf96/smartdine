const dishes: Record<string, { image?: string; description: string }> = {
  "classic beef burger": { image: "classic-beef-burger", description: "A beef patty with melted cheese and a generous swipe of house sauce." },
  "double cheese burger": { image: "double-cheese-burger", description: "Two beef patties layered with melted cheese for a hearty classic." },
  "crispy chicken burger": { image: "crispy-chicken-burger", description: "Crunchy fried chicken with crisp lettuce and creamy mayo." },
  "pepperoni pizza": { image: "pepperoni-pizza", description: "Pepperoni and bubbling mozzarella on a savoury pizza base." },
  "margherita pizza": { image: "margherita-pizza", description: "Tomato sauce, melted mozzarella and aromatic basil." },
  "chicken fajita pizza": { image: "chicken-fajita-pizza", description: "Chicken and peppers seasoned with fajita spices." },
  "loaded fries": { image: "loaded-fries", description: "Golden fries piled with melted cheese and a drizzle of sauce." },
  "french fries": { image: "french-fries", description: "Golden fries with crisp edges and soft centres." },
  "garlic bread": { image: "garlic-bread", description: "Toasted slices brushed with fragrant garlic butter." },
  "fresh lime": { image: "fresh-lime", description: "A chilled lemon and lime drink with a bright citrus finish." },
  "cold coffee": { image: "cold-coffee", description: "Chilled coffee blended with milk for a smooth, creamy sip." },
  "mineral water": { image: "mineral-water", description: "Bottled mineral water to enjoy with your meal." },
  "beer": { image: "beer", description: "A chilled beer to enjoy with your meal." },
};

export function menuPresentation(name: string, description: string | null, demo: boolean) {
  const dish = demo ? dishes[name.trim().toLowerCase()] : undefined;
  return {
    description: dish?.description ?? description?.trim() ?? "",
    image: dish?.image ? `/food/${dish.image}.webp` : null,
  };
}
