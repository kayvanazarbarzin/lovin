# Lavin business processes

The diagrams describe the target customer journeys, with Persian labels and right-to-left sequence flows. Each file contains an editable, non-executable BPMN 2.0 process and diagram coordinates. Open a `.bpmn` file in a BPMN 2.0 modeler to edit it. The [customer presentation](lavin-bpmn.pdf) includes one page per diagram, an integration value page, and a linked index. The image bundle contains individual PNGs and the BPMN files.

## Presentation order

Start with the [end-to-end diagram](00-overview.bpmn). Trace a call or chatbot request through contact identification, lead or support case, assignment, Kanban, and recorded outcome. Then use [content](11-content.bpmn) to show editorial approval and the two publication paths. Use [lead management](04-leads.bpmn), [Kanban](08-kanban.bpmn), and [support](07-support.bpmn) to show ownership, controlled task transitions, and deadline escalation.

- **Arkan chatbot and sales domain.** A consented sales request reaches CRM with its channel and conversation context. Sales can trace the lead to its follow-up and deal.
- **Brand studio and marketing.** Brief, brand review, and controlled publication produce a receipt or manual evidence. Campaign source follows the lead into conversion reporting.
- **Arkan EVAL.** A benchmark gate checks changes to chat behavior and organizational knowledge. Content review uses brand and safety criteria before human approval.
- **Workflow and Kanban.** Flowable assigns and times work from CRM and support events. Kanban shows the authorized work and submits transition requests back to the owning workflow.

Product direction and the base-project decisions are documented in [PRD §§2 and 3.2](../PRD.md). Pilot evidence is available in the [Corteza](../poc/corteza.md), [BPMN](../poc/bpmn-designer.md), [Bale](../poc/bale.md), and [Asterisk](../poc/asterisk.md) reports. End-to-end delivery status is tracked in [T-025 and the phase backlog](../agent/TASKS.md).

## Diagram catalog

| BPMN | Representative path | Product reference |
|---|---|---|
| [00 Overview](00-overview.bpmn) | Call, chatbot, or campaign form → customer context → lead or support case → Kanban → outcome | PRD §§5, 8–11, 17 E2E-01/02 |
| [01 Contact center](01-contact-center.bpmn) | Incoming call → permission-filtered history → recorded outcome or callback task | PRD §9 CTI-004–006, ADR-005 |
| [02 Inbox](02-inbox.bpmn) | Incoming message → shared inbox → human or bot reply → delivery status | PRD §8, ADR-005 |
| [03 Chatbot](03-chatbot.bpmn) | Authorized knowledge search → cited reply, consented lead, or human handoff | PRD §11 AI-001/003/006–008 |
| [04 CRM leads](04-leads.bpmn) | Intake → matching, scoring, and assignment → follow-up → decision | PRD §5 SALE-001–007, BPM-LEAD-01 |
| [05 CRM contacts and accounts](05-contacts.bpmn) | Look up contact → verify the match → link interaction or hold for review | PRD §3.2, §5 SALE-002/003, ADR-005 |
| [06 CRM deals and quotes](06-sales.bpmn) | Draft offer → manager approval → send → record customer decision | PRD §5 SALE-005–008, BPM-QUOTE-01 |
| [07 Support](07-support.bpmn) | Complaint → SLA and assignment → response and closure, with a deadline escalation | BPM-COMPLAINT-01, PRD §17 E2E-02 |
| [08 Tasks and Kanban](08-kanban.bpmn) | Assigned task → transition request → apply or explain the decision | PRD §10.2, ADR-002, AT-06 |
| [09 BPM](09-workflow.bpmn) | Design → dry run → approval and publication → event-driven work | PRD §10.1/10.4, ADR-002 |
| [10 Meetings](10-meetings.bpmn) | Schedule from CRM → send invitation → meet → record next action | PRD §17 E2E-01, backlog E17 |
| [11 Content and brand](11-content.bpmn) | Idea → brief and draft → review or correction → schedule → publish with evidence | PRD §7, BPM-CONTENT-01, E2E-03 |
| [12 CMS](12-cms.bpmn) | Landing page draft → review and correction → publish | PRD §§3.2, 6 MKT-002, 13, backlog E12.F1 |
| [13 Campaigns](13-campaigns.bpmn) | Goal and audience → approved content → launch → measure leads and conversions | PRD §6 MKT-001–007/012 |
| [14 Knowledge](14-knowledge.bpmn) | Validate document and access → index → test retrieval → activate | PRD §11 AI-002/003, §12 EVL-005/006 |
| [15 EVAL](15-evaluation.bpmn) | Model or prompt proposal → benchmark gate → staged release → monitor or roll back | PRD §12, BPM-AI-CHANGE-01, E2E-04 |
| [16 Analytics](16-analytics.bpmn) | Scoped report → source-linked data → funnel and conversion metrics | PRD §§5–6, AT-15, backlog E16 |
| [17 Identity and access](17-access.bpmn) | Sign in → verify identity and scope → grant or audit denial | PRD §14, E2E-05 |
| [18 Admin settings](18-settings.bpmn) | Draft connection change → test → approve and activate or retain active version | PRD §13, E2E-05, AT-14 |
| [19 Backup and recovery](19-recovery.bpmn) | Encrypted backup → test restore → verify service and data consistency | PRD §16.1, AT-19, backlog E18.F2 |
| [20 Monitoring](20-monitoring.bpmn) | Detect issue → notify owner → investigate → verify health and record outcome | PRD §§13 and 16, backlog E18.F1/F5 |

## Validation

All models were validated against the [OMG BPMN 2.0.2 schemas](https://www.omg.org/spec/BPMN/2.0.2/About-BPMN) and read with the repository's `bpmn-moddle`. The graph checks cover start-to-end reachability, labels on decision branches, and arrow routing. The presentation and PNGs use the workspace's Vazirmatn font.
