// The language the visitor picked wins over the browser's next time (see the <head> of index.html).
document.querySelectorAll("a[data-lang]").forEach((link) =>
  link.addEventListener("click", () => {
    try {
      localStorage.setItem("nodusv.lang", link.dataset.lang);
    } catch {
      // Storage is blocked: the link still works.
    }
  }),
);

// The knot: every friend tied to every other. The texts come from the page, in its language.
const knot = document.querySelector(".knot");
const svg = knot.querySelector("svg");
const texts = knot.dataset;
const [add, remove, toggle] = ["add", "remove", "toggle"].map((name) => knot.querySelector(`.${name}`));
const says = knot.querySelector(".says");
const INITIALS = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
const MIN = 2;
const MAX = 10;
let people = 4;
let online = true;

function draw(tag, attributes, parent, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text) node.textContent = text;
  parent.append(node);
  return node;
}

function render(animated) {
  svg.replaceChildren();
  // "You" at the bottom, like the teal node of the logo.
  const spots = Array.from({ length: people }, (_, i) => {
    const angle = Math.PI / 2 + (i * 2 * Math.PI) / people;
    return [235 + 185 * Math.cos(angle), 260 + 185 * Math.sin(angle)];
  });
  const point = draw("g", { class: online ? "point" : "point off" }, svg);
  for (const [x2, y2] of spots) draw("line", { x1: 480, y1: 48, x2, y2 }, point);
  draw("rect", { x: 456, y: 24, width: 48, height: 48, rx: 10 }, point);
  draw("text", { x: 504, y: 12 }, point, texts.point);
  spots.forEach(([x1, y1], i) =>
    spots.slice(0, i).forEach(([x2, y2]) => {
      const tie = draw("line", { class: "tie", pathLength: 1, x1, y1, x2, y2 }, svg);
      // Only the ties of who just arrived are drawn in.
      if (!animated || i !== people - 1) tie.style.animation = "none";
    }),
  );
  spots.forEach(([x, y], i) => {
    const friend = draw("g", { class: i ? "friend" : "friend you" }, svg);
    draw("circle", { cx: x, cy: y, r: 32 }, friend);
    draw("text", { x, y }, friend, i ? INITIALS[i - 1] : texts.you);
  });
  const ties = (people * (people - 1)) / 2;
  const count = (ties === 1 ? texts.one : texts.many).replace("{people}", people).replace("{ties}", ties);
  says.textContent = online ? count : `${texts.off} ${count}`;
  add.disabled = people === MAX;
  remove.disabled = people === MIN;
  toggle.textContent = online ? texts.turnOff : texts.turnOn;
}

add.addEventListener("click", () => {
  people = Math.min(MAX, people + 1);
  render(true);
});
remove.addEventListener("click", () => {
  people = Math.max(MIN, people - 1);
  render(false);
});
toggle.addEventListener("click", () => {
  online = !online;
  render(false);
});
render(false);
knot.hidden = false;
