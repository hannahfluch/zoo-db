import type { Document } from "mongodb";
import { habitats, type Entity } from "./model";

export type MongoSchemaModel = "embedded" | "referenced";

const text = (maxLength: number): Document => ({ bsonType: "string", minLength: 1, maxLength, pattern: "\\S" });
const id = text(100);
const birthDate = { bsonType: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$" };
const checkedAt = { bsonType: "date" };
const notes = text(10000);
const object = (properties: Document, required = Object.keys(properties)): Document => ({
  bsonType: "object", required, additionalProperties: false, properties,
});
const array = (items: Document, maxItems?: number): Document => ({ bsonType: "array", items, ...(maxItems === undefined ? {} : { maxItems }) });
const nullable = (schema: Document): Document => ({ ...schema, bsonType: [schema.bsonType, "null"] });
const animal = object({ id, name: text(80) });
const employee = object({ id, firstName: text(60), lastName: text(60) });
const child = object({ id, name: text(80), birthDate });
const history = (relation: "animal" | "employee") => array(object({
  id, checkedAt, notes, [relation]: relation === "animal" ? animal : employee,
}), 100);

// Persisted documents differ from API input: checkup timestamps are BSON dates,
// and the embedded model stores summaries rather than foreign-key fields.
export function mongoCollectionSchema(entity: Entity, model: MongoSchemaModel): Document {
  const embedded = model === "embedded";
  const fields: Record<Entity, Document> = {
    enclosures: {
      name: text(100), habitatType: { enum: [...habitats] },
      areaSqm: { bsonType: "number", minimum: 0, exclusiveMinimum: true, maximum: 99999999.99 },
      ...(embedded ? { animals: array(child) } : {}),
    },
    employees: {
      firstName: text(60), lastName: text(60), jobTitle: text(80),
      email: { ...text(254), pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$" },
      ...(embedded ? { checkups: history("animal") } : {}),
    },
    animals: {
      name: text(80), birthDate,
      ...(embedded ? {
        enclosure: object({ id, name: text(100) }), parent: nullable(animal),
        children: array(child), checkups: history("employee"),
      } : { enclosureId: id, parentId: nullable(id) }),
    },
    checkups: {
      checkedAt, notes,
      ...(embedded ? { animal, employee } : { animalId: id, employeeId: id }),
    },
  };
  return object({
    _id: id, ...fields[entity],
    _revision: { bsonType: ["int", "long", "double", "decimal"], minimum: 0, multipleOf: 1 },
  }, ["_id", ...Object.keys(fields[entity])]);
}
