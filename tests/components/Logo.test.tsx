import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LOGO_ORANGE } from "../../src/app/_shared/brandGeometry";
import { Logo, LogoGlyph } from "../../src/app/_shared/Logo";

/** FIG-1590: the one Logo component. */

describe("Logo", () => {
  it("is one picture named Figbloom CRM for a screen reader, with the drawings hidden from it", () => {
    const { container } = render(<Logo />);
    expect(screen.getByRole("img", { name: "Figbloom CRM" })).toBeTruthy();
    for (const svg of container.querySelectorAll("svg")) expect(svg.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws the mark and the name by default, and the mark alone for variant mark", () => {
    expect(render(<Logo />).container.querySelectorAll("svg")).toHaveLength(2);
    expect(render(<Logo variant="mark" />).container.querySelectorAll("svg")).toHaveLength(1);
  });

  it("scales with size: both variants are round(size x 1.38) tall, so 24 is 33 and 19 is 26", () => {
    const full = render(<Logo size={24} />).container.querySelectorAll("svg");
    expect(full[0]!.getAttribute("height")).toBe("33");
    expect(full[1]!.getAttribute("height")).toBe("33");
    expect(render(<Logo variant="mark" size={19} />).container.querySelector("svg")!.getAttribute("height")).toBe("26");
  });

  it("keeps the proportions of the drawing (the mark is 200 x 346, the name 1460 x 346)", () => {
    const [mark, word] = Array.from(render(<Logo size={24} />).container.querySelectorAll("svg"));
    expect(Number(mark!.getAttribute("width")) / Number(mark!.getAttribute("height"))).toBeCloseTo(200 / 346, 3);
    expect(Number(word!.getAttribute("width")) / Number(word!.getAttribute("height"))).toBeCloseTo(1460 / 346, 3);
  });

  it("takes its tone from a class, and the leaf is orange on light and dark but follows the text colour in mono", () => {
    for (const tone of ["light", "dark"] as const) {
      const { container } = render(<Logo tone={tone} />);
      expect(container.querySelector(".fb-logo")!.className).toContain(`fb-logo--${tone}`);
      expect(container.querySelector(".fbm-leaf")!.getAttribute("fill")).toBe(LOGO_ORANGE);
    }
    const mono = render(<Logo tone="mono" />).container;
    expect(mono.querySelector(".fbm-leaf")!.getAttribute("fill")).toBe("currentColor");
  });

  it("colours the ring, the smile and the name from the text colour, and `color` overrides it for a page with no stylesheet", () => {
    const { container } = render(<Logo color="#336182" />);
    expect((container.querySelector(".fb-logo") as HTMLElement).style.color).toBe("rgb(51, 97, 130)");
    expect(container.querySelector("circle")!.getAttribute("stroke")).toBe("currentColor");
    expect(Array.from(container.querySelectorAll(".fb-logo__word path")).every((p) => p.getAttribute("fill") === "currentColor")).toBe(true);
  });

  it("holds its layout without any stylesheet (inline), so the error page cannot break it", () => {
    const style = (render(<Logo />).container.querySelector(".fb-logo") as HTMLElement).style;
    expect(style.display).toBe("inline-flex");
    expect(style.whiteSpace).toBe("nowrap");
  });

  it("makes the name's CRM lighter than Figbloom", () => {
    const paths = render(<Logo />).container.querySelectorAll(".fb-logo__word path");
    expect(paths).toHaveLength(2);
    expect(paths[0]!.getAttribute("fill-opacity")).toBeNull();
    expect(Number(paths[1]!.getAttribute("fill-opacity"))).toBeCloseTo(0.72, 2);
  });
});

describe("LogoGlyph (the symbol that CSS sizes, used by the sign-in hero)", () => {
  it("is a bare, hidden svg with the ring on the text colour and the leaf on the brand orange variable", () => {
    const { container } = render(<LogoGlyph className="lg-mark-lg" idSuffix="-hero" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("class")).toBe("lg-mark-lg");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("viewBox")).toBe("0 0 200 346");
    expect(container.querySelector("circle")!.getAttribute("stroke")).toBe("currentColor");
    expect(container.querySelector(".fbm-leaf")!.getAttribute("fill")).toBe("var(--brand-orange)");
  });
});
