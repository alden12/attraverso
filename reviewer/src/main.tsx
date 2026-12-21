import { createRoot } from "react-dom/client";
import { renderRoute } from "./route";
import { FRAME, SCOPE } from "./ui/pane";
import "./ui/styles.css";

/**
 * The committed reviews, bundled in: `reviews/<name>/`, so a review can be read anywhere the repo is, a phone
 * included. What the page reads when there is no server, as when the built file is opened or shared on its own.
 */
const bundled = import.meta.glob<unknown>("../reviews/*/{diff,review}.json", { eager: true, import: "default" });

const root = createRoot(document.getElementById("root")!);
// Every page drawn in the app's scope and frame, as `embed.tsx` draws it inside attraverso's viewer: a wrapper React
// renders, since the element React mounts into is the page's, not React's to set attributes on.
await renderRoute(
  {
    render: (page) =>
      root.render(
        <div className={SCOPE} {...{ [FRAME]: "" }}>
          {page}
        </div>,
      ),
  },
  new URLSearchParams(window.location.search).get("review"),
  bundled,
);
