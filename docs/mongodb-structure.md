# MongoDB document structure

This document specifies the MongoDB persistence variant implemented in
`backend/src/mongo.ts`. The backend supports reads, creation, editing, and deletion, including atomic
embedded updates. The benchmark frontend provides scalable bulk generation.

Keep the four collections `enclosures`, `employees`, `animals`, and `checkups`.
Each holds the authoritative records for its entity. Embed related summaries to
let the frontend render detail pages without joining collections. Embedded IDs
identify the source records; the other embedded fields are duplicated data.

Normal application startup uses MongoDB's required `_id` index and unique indexes
on enclosure `name` and employee `email`. The backend does not create extra relationship,
sorting, or search indexes at startup. The benchmark frontend can explicitly
enable its optional checkup date index for timed comparisons.

The examples use string IDs and ISO date strings as a JSON file format. An
implementation must use the same ID representation throughout and convert
`checkedAt` values to BSON dates when importing. `birthDate` remains a date-only
string (`YYYY-MM-DD`).

## Database schema validation

On every backend startup, both local MongoDB and Atlas install `$jsonSchema`
validators from `backend/src/mongo-schema.ts` on all four collections in each
model. New collections are created with validation; existing collections are
updated using [`collMod`](https://www.mongodb.com/docs/v8.0/reference/command/collmod/).
The database user needs permission to create collections, modify their validators,
and create indexes. Permission failures stop startup instead of disabling validation.

Validation uses `validationLevel: "strict"` and `validationAction: "error"`.
It rejects inserts and updates with missing required fields, unknown properties,
incorrect BSON types, invalid habitats, nonpositive or oversized areas, empty text,
or malformed email/date-only strings. Nested summaries are validated too, and
embedded checkup arrays cannot exceed 100 entries. All IDs are strings;
`checkedAt` must be a BSON date. Optional `_revision` metadata is a nonnegative
integer. The referencing model requires ID fields and rejects embedded summaries
and arrays.

Installing validation preserves existing records and does not scan or repair old
documents. An invalid existing document must satisfy the schema when next updated.
Calendar-date validity and two-decimal area precision remain API checks;
cross-document references, summary consistency, and history ordering remain
application transaction rules. Unique indexes enforce enclosure names and employee
emails. Raw commands are subject to schema validation but still bypass these
application relationship rules.

`bun run test:integration` tests both schemas against local MongoDB;
`bun run test:cloud` runs the same raw-write validation checks against Atlas in
temporary databases and removes them afterward.

## Enclosures

The enclosure detail page receives enclosure information and its animal list.
Embedded animals contain only the fields needed by that list.

```json
{
  "_id": "enclosure-1",
  "name": "Lion Savannah",
  "habitatType": "Savannah",
  "areaSqm": 2500,
  "animals": [
    {
      "id": "animal-4",
      "name": "Kito",
      "birthDate": "2022-06-15"
    }
  ]
}
```

## Employees

The employee detail page receives employee information and recent checkups,
including the animal name for each examination.

```json
{
  "_id": "employee-1",
  "firstName": "Emma",
  "lastName": "Carter",
  "jobTitle": "Veterinarian",
  "email": "emma.carter@example.com",
  "checkups": [
    {
      "id": "checkup-4",
      "checkedAt": "2026-09-04T09:00:00Z",
      "notes": "Minor paw irritation; follow-up scheduled.",
      "animal": { "id": "animal-4", "name": "Kito" }
    }
  ]
}
```

## Animals

The animal detail page receives animal information, an enclosure summary, an
optional parent summary, direct children, and recent checkups with employee names.

```json
{
  "_id": "animal-4",
  "name": "Kito",
  "birthDate": "2022-06-15",
  "enclosure": { "id": "enclosure-1", "name": "Lion Savannah" },
  "parent": { "id": "animal-1", "name": "Nala" },
  "children": [],
  "checkups": [
    {
      "id": "checkup-4",
      "checkedAt": "2026-09-04T09:00:00Z",
      "notes": "Minor paw irritation; follow-up scheduled.",
      "employee": {
        "id": "employee-1",
        "firstName": "Emma",
        "lastName": "Carter"
      }
    }
  ]
}
```

Use `parent: null` when no parent is recorded. Use empty arrays when no related
records exist. Do not recursively embed parents, enclosures, or complete animal
and employee documents inside their summaries.

Each `children` entry contains `id`, `name`, and `birthDate`. The array contains
only direct children and is derived from their recorded `parent`, so it is not
edited independently. For example:

```json
{
  "id": "animal-9",
  "name": "Asha",
  "birthDate": "2026-01-10"
}
```

## Checkups

This collection stores the complete examination history. Each document embeds
animal and employee summaries so the checkup list can display their names.
The animal–employee many-to-many relationship remains represented by checkups:
an animal can be examined by multiple employees, and an employee can examine
multiple animals. The same pair can have multiple examinations.

```json
{
  "_id": "checkup-4",
  "checkedAt": "2026-09-04T09:00:00Z",
  "notes": "Minor paw irritation; follow-up scheduled.",
  "animal": { "id": "animal-4", "name": "Kito" },
  "employee": {
    "id": "employee-1",
    "firstName": "Emma",
    "lastName": "Carter"
  }
}
```

## Array growth and history

Keep only the latest 100 checkups in each animal and employee document, ordered
by `checkedAt` descending and then by checkup ID for deterministic ties. These
arrays are frontend views, not the complete history. Fetch older entries from
`checkups`, filtered by `animal.id` or `employee.id`, with pagination. If an edit
or deletion changes the latest 100, rebuild the affected arrays from that
collection so older entries can fill the gap.

The enclosure animal array represents its current occupants. Scale test data
across enclosures as well as animals and employees; do not place every generated
animal in one enclosure. If real enclosure populations outgrow a practical
document size, that view will also need a bounded summary and a paginated query
against `animals.enclosure.id`.

## Keeping embedded copies consistent

Embedded values represent current data, not historical snapshots.

- Creating a checkup inserts its authoritative document and refreshes the recent
  checkup arrays of the affected animal and employee.
- Editing or deleting a checkup refreshes the affected embedded copies. If its
  animal or employee changes, refresh both the old and new owners.
- Creating an animal adds its summary to its enclosure. Moving it updates its
  enclosure summary and both enclosures' animal arrays.
- Creating a child also adds its summary to its parent's `children` array.
  Editing the child refreshes that summary; changing or clearing its parent
  removes it from the former parent's array and adds it to the new one if set.
  Deleting the child removes its summary from its parent's array.
- Renaming an animal updates its enclosure entry, parent summaries in offspring,
  animal summaries in checkups, and employee checkup arrays containing it.
- Renaming an employee updates employee summaries in checkups and animal checkup
  arrays. Renaming an enclosure updates enclosure summaries in its animals.
- Changes to other duplicated fields, such as animal birth dates, propagate to
  every embedded copy of that field.
- Deleting an animal removes all of its checkups from the authoritative collection,
  removes its enclosure entry, and sets `parent` to null in its offspring. The
  offspring and their own checkups remain. Rebuild each affected employee's recent
  history from the remaining checkups, including older entries that fill gaps.
  Determine affected employees from the complete checkup collection, not just the
  animal's latest 100 embedded entries. Commit all changes in one transaction.
- Reject deleting an occupied enclosure or an employee with checkups.

The backend coordinates creates, edits, and deletes with MongoDB transactions on
the single-node replica set configured by Compose. Related documents are touched
with an internal `_revision` counter to make concurrent relationship writes and
deletions conflict and retry, preserving valid references and current summaries.
This internal counter is omitted from API responses. Enforce required fields,
allowed habitat types, positive areas, nonempty notes, and unique enclosure names
and employee emails as in the relational variant. Relationship validity must
also be checked by the persistence layer.

## Scalable seed and write tests

The [benchmark frontend](benchmark.md) generates 100, 1,000, or 100,000 records per
entity and derives all embedded views from that batch. Selecting both databases
uses the same generated attributes, relationships, and IDs. Each entity is stored
once in its authoritative collection with summaries copied into the appropriate
views. Batches append; the reset action clears both databases.

For benchmark reporting, distinguish a logical operation (for example, creating
one checkup) from its database writes (the checkup insert and updates to two
embedded views). Include those updates in measured work. Record the operation
mix, dataset sizes, completed cases, failures, and elapsed time so the MongoDB
and relational results can be compared on the same workload.

## Separate referencing model

`ReferencedMongoStore` uses the same MongoDB server but a separate database,
`zoo_referenced` (override with `MONGO_REFERENCE_DATABASE`). It retains four collections:

- `enclosures`: `_id`, `name`, `habitatType`, `areaSqm`
- `employees`: `_id`, `firstName`, `lastName`, `jobTitle`, `email`
- `animals`: `_id`, `name`, `birthDate`, `enclosureId`, nullable `parentId`
- `checkups`: `_id`, `checkedAt`, `notes`, `animalId`, `employeeId`

IDs are strings, as in the embedded model. No relationship summaries or history
arrays are stored. `$lookup` resolves relationships for the existing CRUD frontend;
the returned nested summaries are API representations, not persisted embedding.
Application transactions validate references, restrict deletion of occupied
enclosures/employees with checkups, cascade animal checkups, and clear offspring
parent IDs. `_revision` is internal concurrency metadata used to serialize reference
creation against deletion. Raw MongoDB commands bypass these application rules.

Select **MongoDB referencing** in the data frontend, or use `/api/mongoRef/...`.
To copy existing PostgreSQL data into an empty referencing database, run
`docker compose exec backend bun run seed:mongo-ref`. The existing `seed:mongo`
command still imports only the embedded model.
