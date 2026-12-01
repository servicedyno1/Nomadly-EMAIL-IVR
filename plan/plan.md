# Solo Developer Portfolio and Hire-Me Website

A personal website that shows the live products already built (CloudIVR, Jujucloud, Noteller, Dealdeo) as case studies.
Its job is to turn visitors into project enquiries and booked calls for a solo developer for hire.

## Who it's for

- **Prospective clients**: founders and small businesses who need a product built and want proof the developer has shipped real, working products.
- **The developer (site owner)**: receives enquiries, reads them in a private inbox, and edits the site's content without help.

## Core features and experience

**Public site**
- **Home**: a clear statement of what the developer builds, a "Start a project" button, and the four projects up front.
- **Project case studies**, one page each, in the same shape: the problem, what was built, the main features, a link to the live site, and screenshots of its public pages.
  - **CloudIVR**: web app for business phone numbers, call menus, bulk SMS and travel eSIMs.
  - **Jujucloud**: hosting and domain store with online checkout.
  - **Noteller**: crypto payment gateway where merchants are paid straight to their own wallet, with payment links, invoices and developer tools.
  - **Dealdeo**: escrow for online deals (freelance work, domains, websites, digital goods), with a dispute process and no account needed.
- **What I build**: the kinds of work offered, drawn from the four projects: payments and checkout, telephony and SMS, Telegram bots, customer dashboards, marketplaces and escrow.
- **How I work**: a short step-by-step from first call to launch.
- **About**: a short personal introduction.
- **No prices anywhere.** Every route ends in "Request a quote".

**Hiring**
- **Project enquiry form**: name, email, what they want built, budget range, timeline. The visitor sees a confirmation on screen.
- **Book-a-call button** beside the form, opening the developer's own scheduling page.
- Every enquiry is saved and a notification email is sent to the developer, with the visitor's address as reply-to so a reply goes straight to them.
- Basic protection against spam and repeated submissions.

**Private owner area (sign-in required, owner only)**
- **Enquiry inbox**: list of enquiries, newest first, each marked New, Replied or Closed.
- **Content editor**: change project text, links, the About text, the site name, the book-a-call link and the notification email address.

## User flow

**Visitor**
1. Lands on Home and sees what is offered and the four projects.
2. Opens a case study, reads it, and visits the live product.
3. Taps "Start a project", then either fills in the enquiry form or books a call.
4. Sees a confirmation that the enquiry was received.

**Owner**
1. Gets an email for each new enquiry and replies directly from their mailbox.
2. Signs in to the private area to see all enquiries and mark their status.
3. Edits project text or links whenever something changes.

## UI/UX feel

- Confident and plain-spoken: reads like one skilled person, not an agency.
- The work is the centrepiece: large project screenshots, short text, no stock photos.
- Distinctive rather than template-like, with a left-aligned layout, generous spacing and subtle motion on load and hover.
- The "Start a project" button is always within reach.
- Works equally well on a phone and a computer.

## Implementation phases

**Phase 1 — MVP (built now)**
- Home, four case-study pages, What I build, How I work, About.
- Enquiry form with saved enquiries and email notification.
- Book-a-call button.
- Private owner area: enquiry inbox and content editor.

**Phase 2**
- Client testimonials and results figures, supplied by the developer.
- Short articles or build notes to help the site get found in search.
- Automatic confirmation email to the visitor after an enquiry.
- Visitor numbers and which projects attract the most enquiries.

**Phase 3**
- Fixed service packages and deposits paid online, if pricing is later made public.
- Client area for project progress and file sharing.
- More languages.

## Assumptions

- Agreed: presented as a solo developer for hire; a standalone site, separate from Nomadly; enquiry form plus a book-a-call link; no prices, quote on request.
- Nothing in the Nomadly bots, CloudIVR or the production server is changed.
- The older CloudIVR Home / Travel eSIM plan was preserved, as agreed, in a separate saved file.
- The earlier bots and CloudIVR improvement plan is dropped for now, as agreed, and is not saved.
- **Noteller and Dealdeo descriptions are written from the live sites during the build.** Both sites are public, but they could not be opened while this plan was written, so the outlines above come from public search summaries. At the start of the build both sites are read directly and the case studies are written from what is there. They are marked as drafts in the editor only if a site still cannot be read.
- The developer's role on all four projects is stated as "designed and built"; this is editable.
- The four projects are the complete list. The Telegram bots are mentioned under CloudIVR's parent work, not as a separate case study.
- No testimonials, client names, user counts or revenue figures are shown, because none were provided. None are invented.
- Screenshots show only public pages of the live sites, with no customer data.
- The developer's name, photo and About text are editable placeholders until supplied.
- The domain name is supplied by the developer and connected after the site is published; until then the site runs on a temporary address.
- The book-a-call link is the developer's own scheduling page. The button stays hidden until the link is entered.
- Notification emails need the developer's real email address, requested at the start of the build. Without it, enquiries are still saved in the inbox but no email is sent.
- Notification emails come from a shared platform sending address, not the developer's own domain; only the display name (the site name) is set.
- Owner sign-in uses the platform's managed sign-in with email and Google, restricted to the developer's email address. Visitors never sign in.
- The site is in English only.
