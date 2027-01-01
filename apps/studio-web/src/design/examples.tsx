import type { CSSProperties } from "react";
import type { DesignKit } from "../../../../src/core/design-kit.js";

type Mode = "light" | "dark";
type Props = { kit: DesignKit; mode: Mode };

/** Names of their own, because the page of Forge has a `--color-line` too. */
const styleOf = ({ colors, values }: DesignKit, mode: Mode) =>
  ({
    colorScheme: mode,
    ...Object.fromEntries([
      ...Object.entries(colors).map(([name, color]) => [`--kit-color-${name}`, color[mode]]),
      ...Object.entries(values).map(([name, value]) => [`--kit-${name}`, value]),
    ]),
  }) as CSSProperties;

/** Parts of an app that does not exist, in the values of one that does. */
export const Examples = ({ kit, mode }: Props) => (
  <section
    aria-label={mode === "light" ? "Light" : "Dark"}
    className="kit"
    style={styleOf(kit, mode)}
  >
    <h3>A title that says what this is</h3>
    <p>
      Text that people read. <span className="kit-link">A link</span> and <code>code</code>.
    </p>
    <small>Quiet text for what matters less.</small>
    <h4>Colors</h4>
    <div className="kit-row">
      {Object.keys(kit.colors).map((name) => (
        <span key={name} className="kit-color">
          <i style={{ background: `var(--kit-color-${name})` }} />
          {name}
        </span>
      ))}
    </div>
    <h4>Actions and fields</h4>
    <div className="kit-row">
      <button type="button" className="kit-main">
        Save the order
      </button>
      <button type="button">Cancel</button>
    </div>
    <p>
      <label>
        Email
        <input type="email" placeholder="ana@example.com" />
      </label>
    </p>
    <h4>Messages</h4>
    <p className="kit-good">✓ The order is saved.</p>
    <p className="kit-warning">! Only two are left.</p>
    <p className="kit-bad">× The card was refused. Try another one.</p>
    <h4>A card</h4>
    <div className="kit-card">
      <strong>Order 1042</strong>
      <p>Three products, ready to send.</p>
      <small>Changed 5 minutes ago</small>
    </div>
    <h4>A table</h4>
    <table>
      <thead>
        <tr>
          <th>Product</th>
          <th>Price</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>Green tea</td>
          <td>8.50 €</td>
        </tr>
        <tr>
          <td>Black tea</td>
          <td>7.20 €</td>
        </tr>
      </tbody>
    </table>
  </section>
);
