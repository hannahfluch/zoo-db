import { expect } from "bun:test";
import type { MongoClient } from "mongodb";
import { MongoStore } from "../../src/mongo";
import { ReferencedMongoStore } from "../../src/mongo-referenced";
import { batchIds, generateBatch, insertMongo } from "../../src/benchmark-data";
import { entities } from "../../src/model";

// Used against both Compose and Atlas. Raw driver writes bypass API validation.
export async function verifyMongoValidation(client: MongoClient, namespace: string) {
  for (const Store of [MongoStore, ReferencedMongoStore]) {
    const referenced = Store === ReferencedMongoStore;
    const store = new Store(client, `${namespace.slice(0, 34)}_${referenced ? "vr" : "ve"}`);
    try {
      // Simulate an existing database without validators and preserve its data.
      await store.collection("enclosures").insertOne({
        _id: "legacy", name: "Legacy enclosure", habitatType: "Savannah", areaSqm: 120.25,
        ...(!referenced ? { animals: [] } : {}),
      });
      await store.init({ manageReplicaSet: false });
      await store.init({ manageReplicaSet: false });
      expect(await store.collection("enclosures").countDocuments()).toBe(1);
      const collections = await store.db.listCollections({}, { nameOnly: false }).toArray();
      for (const entity of entities) {
        const options = collections.find(c => c.name === entity)!.options!;
        expect(options.validationLevel).toBe("strict");
        expect(options.validationAction).toBe("error");
        expect(options.validator.$jsonSchema.required).toContain("_id");
        await expect(store.collection(entity).insertOne({ _id: "missing-fields" })).rejects.toMatchObject({ code: 121 });
      }
      const batch = generateBatch(3, 42);
      const ids = batchIds(batch);
      await insertMongo(store, batch, ids, () => {});
      const rejectUpdate = async (entity: typeof entities[number], update: any) => {
        await expect(store.collection(entity).updateOne({ _id: ids[entity][0] }, update)).rejects.toMatchObject({ code: 121 });
      };
      await rejectUpdate("enclosures", { $set: { habitatType: "Desert" } });
      for (const areaSqm of [0, -1, 100000000, "100"]) await rejectUpdate("enclosures", { $set: { areaSqm } });
      await rejectUpdate("employees", { $set: { email: "invalid" } });
      await rejectUpdate("employees", { $set: { firstName: " ", unknown: true } });
      await rejectUpdate("animals", { $unset: { birthDate: "" } });
      await rejectUpdate("animals", { $set: { birthDate: new Date() } });
      await rejectUpdate("animals", { $set: { birthDate: "2020-13-01" } });
      await rejectUpdate("checkups", { $set: { checkedAt: "2026-01-01T00:00:00Z" } });
      await rejectUpdate("checkups", { $set: { notes: " " } });
      await rejectUpdate("checkups", { $set: { unknown: true } });
      await rejectUpdate("animals", { $set: { _revision: -1 } });
      await store.collection("animals").updateOne({ _id: ids.animals[0] }, { $inc: { _revision: 1 } });
      if (referenced) {
        await rejectUpdate("animals", { $set: { enclosureId: 123 } });
        await rejectUpdate("animals", { $set: { parentId: {} } });
        await rejectUpdate("animals", { $set: { children: [] } });
        await rejectUpdate("checkups", { $unset: { employeeId: "" } });
      } else {
        await rejectUpdate("animals", { $set: { "enclosure.name": 123 } });
        await rejectUpdate("animals", { $set: { parent: { id: "parent" } } });
        await rejectUpdate("enclosures", { $push: { animals: { id: "child", name: "Child" } } });
        await rejectUpdate("checkups", { $set: { "employee.firstName": false } });
        for (const entity of ["animals", "employees"] as const) {
          const relation = entity === "animals" ? { employee: { id: "vet", firstName: "Test", lastName: "Vet" } } : { animal: { id: "animal", name: "Test" } };
          const entry = { id: "checkup", checkedAt: new Date(), notes: "Healthy", ...relation };
          await rejectUpdate(entity, { $set: { checkups: Array.from({ length: 101 }, () => entry) } });
          await rejectUpdate(entity, { $set: { checkups: [{ ...entry, checkedAt: "2026-01-01" }] } });
        }
      }
    } finally { await store.db.dropDatabase(); }
  }
}
