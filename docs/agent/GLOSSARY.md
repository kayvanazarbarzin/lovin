# Glossary (use these exact terms in code)

| Term (code) | فارسی | Meaning |
|---|---|---|
| tenant | سازمان | Top-level organisation. One today; multi-tenant ready. |
| businessUnit | واحد کسب‌وکار | Division/branch inside a tenant. |
| team | تیم | Group of users; main RBAC scope. |
| principal | کاربر/سرویس | Authenticated user or service account. |
| permission | مجوز | `module.resource.action`, e.g. `crm.lead.view`. |
| scope | دامنه دسترسی | `tenant \| business_unit \| team \| assigned \| own`. |
| lead | سرنخ | Unqualified prospect. |
| account | حساب/شرکت | Customer company (CRM). Not a channel account. |
| contact | مخاطب | Person in CRM. |
| identity | هویت کانالی | Phone/Bale/Rubika/email id linked to a contact with confidence. |
| deal | فرصت فروش | Opportunity in a pipeline stage. |
| ticket | پرونده پشتیبانی | Support case or complaint (`care.ticket`). PRD calls it Case. |
| board / column / task | برد / ستون / تسک | Kanban. `kind = standalone \| bpm`. |
| transition | انتقال | Requested move of a task/deal; validated server-side. |
| processDefinition / processInstance | تعریف/نمونه فرایند | Flowable BPMN. |
| channelAccount | حساب کانال | A bot/mailbox on Bale, Rubika, Telegram, email, webchat. |
| conversation / message | گفتگو / پیام | Unified inbox. |
| pbxConnection / call / leg | اتصال مرکز تلفن / تماس / بخش تماس | CTI. |
| brandCore | هسته برند | Versioned brand profile of one brand (= business unit): 13 sections (audience, value proposition, tone, red lines…); one approved version is current (`cntn`, ADR-008). |
| creativeBrief | بریف خلاق | Request for content: goal, audience, channel, format, time budget, constraints, sources; linked to a brand. |
| touchpoint | نقطه تماس | One planned contact of a campaign: channel + content + segment + schedule; running it creates a publication or a broadcast. |
| segment | بخش مخاطبان | Saved audience rules (CRM fields, activity, consent, dates, channel); immutable versions; preview counts only allowed contacts. |
| manualHandoff | تحویل دستی | A publish/send step on a channel without an official API: Lavin exports the bundle and opens a task; done only with uploaded evidence, never a fake success. |
| suite (golden set) | مجموعهٔ طلایی | Versioned set of evaluation cases (`eval.suite`); every edit or import is a new immutable `suite_version`. |
| testCase | مورد ارزیابی | One case of a suite version: turns sent to the target, expected behaviour, failure signals, must/must-not phrases, category, weight (`eval.test_case`). |
| rubric / judge / gate | روبریک / داور / گیت | Versioned scoring rules; the four model judges (Expectation, Faithfulness, Brand Voice, Safety); the fail-closed pass/fail check before a release (ADR-009). |
| outbox / inbox | صف خروجی/ورودی رویداد | Reliable events (`evnt` schema). |
| correlationId | شناسه پیگیری | Request trace id across services. |
