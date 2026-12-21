// The viewer as this package serves it - the dev server and the loopback host - with the reviewer's PRs built in as a
// page (VIEW-74.2), shown when the host serves the reviewer's data. The hosted viewer and the site have their own entry
// points and leave it out.
import { ReviewsPage } from "@reviewer-ui/embed";
import { mountViewer } from "./mount";

mountViewer({ pages: [{ key: "reviews", label: "reviews", Page: ReviewsPage }] });
