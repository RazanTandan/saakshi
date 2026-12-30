# Guide to test Saakshi manually

Follow this from top to bottom. Every step says who to be, what to type and what you should see. Tick the boxes as you go and write anything you don't like in the [feedback table](#feedback) at the end.

**Site:** https://saakshi-q3im.onrender.com (the first page can take about a minute to load)

## Before you start

**It is safe to click anything.** All people and money are made up, and everything resets every night at 02:00 Nepal time.

**The demo is shared.** If someone else used it today, your balances may differ from the ones here. Check that the _change_ is right, for example that a Rs 1,000 deposit adds Rs 1,000.

**To change person:** click **Sign out** (bottom left), scroll to **Try the demo** and click a name. No password is needed.

**Don't refresh the page while signed in.** A refresh locks your signing key. If it happens, click **Use the demo key for …** and carry on.

**Keep one small image ready** (any JPG or PNG under 2 MB). Use it wherever the site asks for a document. Don't use a real ID.

### The people you can be

| Name                                        | Job          | What they do                                                 |
| ------------------------------------------- | ------------ | ------------------------------------------------------------ |
| Sita Teller, Bina Teller                    | Teller       | Take deposits, pay withdrawals, register members, count cash |
| Hari Manager, Gita Manager                  | Manager      | Approve things, propose loans, manage staff keys             |
| Ram Board, Maya Board                       | Board member | Approve large withdrawals and loans                          |
| Regulator One, Auditor One                  | Outsiders    | Watch everything and can veto                                |
| Governor (Regulator / Auditor / Federation) | Outsiders    | Approve changes to staff keys                                |

### The members you can search for

This is what to type in **Search members**, and in the **Account** box on the deposit and withdrawal pages. Type at least 2 letters of the name, or the full member number.

| Member number | Name            | Starting balance                        |
| ------------- | --------------- | --------------------------------------- |
| M-000001      | Sunita Shrestha | Rs 95,750                               |
| M-000002      | Bikash Tamang   | Rs 32,500                               |
| M-000003      | Kamala Gurung   | Rs 5,20,000 (Rs 3,00,000 of it on hold) |
| M-000004      | Ramesh Karki    | Rs 14,000                               |
| M-000005      | Anita Maharjan  | Rs 84,000                               |
| M-000006      | Dipak Adhikari  | Rs 66,000                               |
| M-000007      | Laxmi Thapa     | Rs 34,500                               |
| M-000008      | Suresh Rai      | Rs 11,500                               |

### Words you will see

- **Witnessed:** the outside organisations have signed the entry, so it counts. This usually takes a few seconds.
- **Proposal:** a request that needs other people's approval first.
- **Execute:** carry out a proposal after it is approved. Approving alone does not move money.
- **Veto:** the regulator or auditor stops a proposal.

## Part 1: The front page

Stay signed out.

- [ ] **1.1** Read the page from top to bottom. Is it clear what Saakshi does?
- [ ] **1.2** In the example record, click **Change this old record**. The amount changes and all three witnesses say **No match**. Click **Put it back**.
- [ ] **1.3** Click **What it solves**, **How it works** and **Enter the app** in the top menu. Each one jumps to its section.
- [ ] **1.4** Click **नेपाली**. Everything changes to Nepali. Switch back to English.

## Part 2: Members (Sita Teller)

- [ ] **2.1** Sign in as **Sita Teller**. Home says "Namaste, Sita Teller" and **Witnesses online** shows 3 / 3.
- [ ] **2.2** Click **Members** and type `Sunita`. One row appears: M-000001, Sunita Shrestha, Open.
- [ ] **2.3** Try these searches:

  | Type       | You should see           |
  | ---------- | ------------------------ |
  | `ra`       | Ramesh Karki, Suresh Rai |
  | `M-000003` | Kamala Gurung            |
  | `सुनिता`    | Sunita Shrestha          |
  | `zz`       | "No members found."      |
  | `a`        | A hint to type 2 letters |

- [ ] **2.4** Search `Kamala` and click **M-000003**. Her details open, with most of her ID number hidden.
- [ ] **2.5** Click **Account**. You see Balance, Available and On hold, then her recent entries.

## Part 3: Deposit (Sita Teller)

- [ ] **3.1** Click **Deposit**. Type `Sunita` in **Account** and **click her name in the list**. The button stays off until you do.
- [ ] **3.2** Type `1000` as the amount and click **Sign and record deposit**. A receipt appears, then **✅ Witnessed**.
- [ ] **3.3** Click **Account** on the receipt. Her balance went up by Rs 1,000.
- [ ] **3.4** Start another deposit and try the amounts `abc`, `0` and `-5`. Each is refused with "Enter an amount in rupees…".

## Part 4: Small withdrawal (Sita Teller)

Up to Rs 25,000 is paid out directly, without approval.

- [ ] **4.1** Click **Withdrawal**, choose `Sunita` and type `2000`. It says the money is paid directly and shows how much more you can pay out today.
- [ ] **4.2** Click **Sign withdrawal**. **Hand over cash** works only after **✅ Witnessed**. Click it, and you see "Cash handed over."
- [ ] **4.3** Start another withdrawal, choose `Suresh` and type `20000`, which is more than he has. It is refused with "Not enough available balance."

## Part 5: Medium withdrawal (Sita, then Hari, then Sita)

From Rs 25,000 to Rs 2,00,000 needs one manager.

- [ ] **5.1** As **Sita**, withdraw `30000` from `Anita`. The button now says **Sign withdrawal proposal**. Click it and **note the entry number**, for example #54. That is also the proposal number.
- [ ] **5.2** Open Anita's account. Rs 30,000 is **On hold**, but her balance has not changed.
- [ ] **5.3** Sign in as **Hari Manager**. Click **Proposals**, open your proposal and click **Approve**. The status becomes **Ready to execute**.
- [ ] **5.4** Sign in as **Sita**. Click **Proposals**, set **Show** to **Ready to execute**, open the proposal and click **Execute**. The status becomes **Executed**.
- [ ] **5.5** Open Anita's account. Her balance is now Rs 30,000 lower and nothing is on hold.

**Cancel one:**

- [ ] **5.6** As **Sita**, propose a `30000` withdrawal from `Dipak`. Open it in **Proposals** and click **Cancel proposal**. The status becomes **Cancelled** and his money is no longer on hold.

## Part 6: Register a new member (Sita, then Hari)

- [ ] **6.1** As **Sita**, click **New member** and enter:

  | Field                            | Type this                                       |
  | -------------------------------- | ----------------------------------------------- |
  | Full name                        | `Test Bahadur`                                  |
  | Citizenship / national ID number | `TEST-12345` (if it is taken, use other digits) |
  | Phone                            | `9812345678`                                    |
  | Address                          | `Pokhara-6`                                     |
  | Date of birth                    | 15 May 1990                                     |
  | ID document scan                 | your test image                                 |

- [ ] **6.2** Click **Register member**. A member card appears with a QR code and a **Backup code**. **Copy the backup code now**, because it is shown only once. You need it in Part 7.
- [ ] **6.3** Click **Print card**. The print preview shows a clean card. Close it.
- [ ] **6.4** Register another member with the same ID number. It is refused: "A member with this ID number is already registered."
- [ ] **6.5** Search `Test Bahadur` in **Members**. The account says **Waiting for approval**.
- [ ] **6.6** As **Hari Manager**, open the **Account opening** proposal in **Proposals**. Click **Approve**, then **Execute**.
- [ ] **6.7** As **Sita**, deposit `3000` for `Test Bahadur`. It works, because the account is now open.

## Part 7: The member checks their own balance

Members have no login. They only use the code on their card.

- [ ] **7.1** Sign out. Under **Try the demo**, find **Members**, copy Sunita's code and click **Open the member portal**.
- [ ] **7.2** Paste the code and click **Check my account**. You see **✅ Verified by Regulator and Auditor**, her balance and her history. Your deposit and withdrawal from Parts 3 and 4 are there.
- [ ] **7.3** Click **Check another card** and type `hello`. It says "This is not a Saakshi card code."
- [ ] **7.4** Check the backup code you copied in 6.2. It shows Test Bahadur's account with Rs 3,000.
- [ ] **7.5** Optional, on a phone: open the portal, click **Scan card with camera** and scan the QR code from 6.2.

## Part 8: Large withdrawal and veto

Above Rs 2,00,000 needs a manager, a board member and a waiting time. The regulator or auditor can veto during the wait.

> **You have 10 minutes.** The clock starts when Sita makes the proposal, not when it is approved. Do 8.2 to 8.6 without a break.

- [ ] **8.1** As **Sita**, deposit `600000` for `Suresh`, so he has enough money.
- [ ] **8.2** Make two withdrawal proposals for `Suresh`: first `250000`, then `260000`. Note both numbers. The first will be vetoed and the second will be paid.
- [ ] **8.3** As **Hari Manager**, approve both.
- [ ] **8.4** As **Maya Board**, approve both. Each one now says **Approved, in waiting period** and shows a **Can execute after** time.
- [ ] **8.5** Sign out and click **Regulator One**. The oversight dashboard opens. Under **Alerts** you see **Large withdrawal fully approved** for both.
- [ ] **8.6** Under **Open proposals**, find the Rs 2,50,000 one. Choose the reason **Suspicious** and click **Veto**. It says **Vetoed** and "Veto delivered directly to 3 of 3 witnesses."
- [ ] **8.7** After the 10 minutes, sign in as **Sita** and open the Rs 2,60,000 proposal. It is now **Ready to execute**. Click **Execute**.
- [ ] **8.8** Open the Rs 2,50,000 proposal. It says **Vetoed** and has no Execute button.

To get back to the staff app from the oversight page, open the site address again.

## Part 9: Loans

**A normal loan needs two board members.**

- [ ] **9.1** As **Hari Manager**, open `Laxmi` in **Members** and click **Propose loan**.
- [ ] **9.2** Type `50000`, choose a purpose, add your test image as the collateral document and click **Sign loan proposal**.
- [ ] **9.3** Approve it as **Ram Board**, then as **Maya Board**.
- [ ] **9.4** As **Hari**, open the proposal and click **Execute**. Laxmi's balance goes up by Rs 50,000.
- [ ] **9.5** As **Sita**, open Laxmi's **Account**. Under **Loans**, type `10000` and click **Sign repayment**. **Outstanding** drops to Rs 40,000.
- [ ] **9.6** Try to repay `99999`. It is refused as more than the loan outstanding.

**A loan to a staff member's relative is flagged and also needs the auditor.**

- [ ] **9.7** As **Gita Manager**, open `Anita` in **Members**. Under **Declare a related party**, choose **Sita Teller** and **Spouse**, then click **Record declaration**.
- [ ] **9.8** Click **Propose loan** and type `20000`. A **Related party** warning appears and its box can't be unticked. Add your image and sign.
- [ ] **9.9** Approve it as **Ram Board** and **Maya Board**.
- [ ] **9.10** Sign out and click **Auditor One**. Find the loan, marked **Related party**, and click **Approve**.
- [ ] **9.11** Once 10 minutes have passed since 9.8, **Gita** can open it and click **Execute**.

## Part 10: Cash count (Sita, then Hari, then Sita)

- [ ] **10.1** As **Sita**, click **Cash count**, type `100000` and click **Sign cash count**. This is wrong on purpose.
- [ ] **10.2** As **Hari Manager**, open the proposal and click **Approve**. It then says a teller still has to execute it.
- [ ] **10.3** As **Sita**, open the proposal and click **Execute**.
- [ ] **10.4** As **Regulator One**, scroll to **Cash-count differences**. Your count is listed with what the ledger expected and the difference.

## Part 11: Daily limit (Bina Teller)

One person can pay out at most Rs 1,00,000 a day without approval. Bina starts with Rs 85,000 left, because the sample data already used Rs 15,000.

- [ ] **11.1** As **Bina**, withdraw `25000` from `Kamala` three times. The amount left today drops each time.
- [ ] **11.2** Start a fourth withdrawal of `25000`. It now says your daily limit leaves only Rs 10,000 and a manager must approve.

## Part 12: Remove a staff member's key

> **Do this last.** Bina can't sign in again until the nightly reset.

- [ ] **12.1** As **Hari Manager**, click **Staff keys**. Next to **Bina Teller**, choose **Left the organisation** and click **Propose revoking**.
- [ ] **12.2** Sign out and click **Governor (Regulator)**. Find **Revoke staff key** and click **Approve**.
- [ ] **12.3** Open the site again, click **Governor (Auditor)** and approve it there too.
- [ ] **12.4** As **Hari**, open the proposal and click **Execute**. In **Staff keys**, Bina now shows **No key**.
- [ ] **12.5** Sign out and try to sign in as **Bina**. It is refused, with a message that her demo key was revoked.

## Part 13: Look and feel

- [ ] **13.1** Repeat one deposit in Nepali. Is any text still in English, cut off or odd?
- [ ] **13.2** Open the site on a phone. Try the front page, a member search and a deposit. Is anything too small or off the screen?
- [ ] **13.3** While signed in, refresh the page. It asks for your key again. Is that message clear?
- [ ] **13.4** On each page, ask: did I know what to do without this guide?

## Problems I already know about

You don't need to report these.

1. **"24 hours" is 10 minutes here.** Several pages say 24 hours, but the demo shortens it to 10 minutes.
2. **The sample loan to Dipak (Rs 4,00,000) can never be finished.** Ram proposed it, so he can't approve it, and it needs two board members when there are only two.

## Feedback

Add a row for each thing you want changed. Rough notes are fine.

| Step | What happened or what I didn't like | What I want instead | How important (high / medium / low) |
| ---- | ----------------------------------- | ------------------- | ----------------------------------- |
|      |                                     |                     |                                     |
|      |                                     |                     |                                     |
|      |                                     |                     |                                     |
|      |                                     |                     |                                     |
|      |                                     |                     |                                     |
