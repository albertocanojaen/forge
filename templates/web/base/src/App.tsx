import { useState } from "react";

/** This is the example of the template. Replace it with your first story. */
export default function App() {
  const [count, setCount] = useState(0);
  return (
    <main>
      <h1>__NAME__</h1>
      <button type="button" onClick={() => setCount(count + 1)}>
        Count is {count}
      </button>
    </main>
  );
}
