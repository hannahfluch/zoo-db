import { randomUUID } from "node:crypto";
import type { ClientSession, Document } from "mongodb";
import { MongoStore } from "./mongo";
import type { MongoSchemaModel } from "./mongo-schema";
import { HttpError, searchFields, type Entity, type Input, type ListOptions } from "./model";

// Only IDs are persisted. Lookup summaries exist solely in the API response.
export class ReferencedMongoStore extends MongoStore {
  protected override get schemaModel(): MongoSchemaModel { return "referenced"; }
  lookups(entity: Entity): Document[] {
    const relations = entity === "animals" ? [["enclosures", "enclosureId", "enclosure"], ["animals", "parentId", "parent"]] : entity === "checkups" ? [["animals", "animalId", "animal"], ["employees", "employeeId", "employee"]] : [];
    return relations.flatMap(([from, localField, as]) => [
      { $lookup: { from, localField, foreignField: "_id", as, pipeline: [{ $project: { _id: 0, id: "$_id", name: 1, firstName: 1, lastName: 1 } }] } },
      { $unwind: { path: `$${as}`, preserveNullAndEmptyArrays: true } },
      { $set: { [as]: { $ifNull: [`$${as}`, null] } } },
    ]);
  }
  async list(entity: Entity, options: ListOptions) {
    const filter: Document = {};
    const keys = entity === "animals" ? ["enclosureId", "parentId"] : entity === "checkups" ? ["animalId", "employeeId"] : [];
    for (const key of keys) if (options[key as keyof ListOptions]) filter[key] = options[key as keyof ListOptions];
    const pipeline: Document[] = [{ $match: filter }, ...this.lookups(entity)];
    if (options.q) pipeline.push({ $match: { $or: searchFields[entity].map(field => ({ [field]: { $regex: options.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } })) } });
    pipeline.push({ $facet: {
      items: [{ $sort: entity === "checkups" ? { checkedAt: -1, _id: -1 } : { _id: 1 } }, { $skip: (options.page - 1) * options.limit }, { $limit: options.limit }],
      count: [{ $count: "total" }],
    } });
    const [result] = await this.collection(entity).aggregate(pipeline).toArray();
    return { items: result.items.map((doc: Document) => this.normalize(doc)), total: result.count[0]?.total ?? 0, page: options.page, limit: options.limit };
  }
  async get(entity: Entity, id: string) {
    const [doc] = await this.collection(entity).aggregate([{ $match: { _id: id } }, ...this.lookups(entity)]).toArray();
    return doc ? this.normalize(doc) : null;
  }
  private async write<T>(operation: (session: ClientSession) => Promise<T>) {
    const session = this.client.startSession();
    try { return (await session.withTransaction(() => operation(session)))!; }
    catch (error: any) { if (error.code === 11000) throw new HttpError(409, "An enclosure name or employee email already exists."); throw error; }
    finally { await session.endSession(); }
  }
  private async validateReferences(entity: Entity, id: string, input: Input, session: ClientSession) {
    if (entity === "animals" && input.parentId === id) throw new HttpError(400, "An animal cannot be its own parent.");
    const references: [Entity, string][] = entity === "animals" ? [["enclosures", input.enclosureId], ...(input.parentId ? [["animals", input.parentId] as [Entity, string]] : [])] : entity === "checkups" ? [["animals", input.animalId], ["employees", input.employeeId]] : [];
    for (const [related, key] of references) {
      // Touch targets to serialize against concurrent deletes, like the embedded store.
      const record = await this.collection(related).findOneAndUpdate({ _id: key }, { $inc: { _revision: 1 } }, { session });
      if (!record) throw new HttpError(400, `Related ${related} record does not exist.`);
    }
  }
  async create(entity: Entity, input: Input) {
    const id = randomUUID();
    await this.write(async session => {
      await this.validateReferences(entity, id, input, session);
      await this.collection(entity).insertOne({ _id: id, ...input, ...(entity === "checkups" ? { checkedAt: new Date(input.checkedAt) } : {}) }, { session });
    });
    return (await this.get(entity, id))!;
  }
  async update(entity: Entity, id: string, input: Input) {
    await this.write(async session => {
      if (!await this.collection(entity).findOne({ _id: id }, { session })) throw new HttpError(404, "Record not found");
      await this.validateReferences(entity, id, input, session);
      await this.collection(entity).updateOne({ _id: id }, { $set: { ...input, ...(entity === "checkups" ? { checkedAt: new Date(input.checkedAt) } : {}) } }, { session });
    });
    return (await this.get(entity, id))!;
  }
  async delete(entity: Entity, id: string) {
    await this.write(async session => {
      const options = { session };
      if (!await this.collection(entity).findOne({ _id: id }, options)) throw new HttpError(404, "Record not found");
      if ((entity === "enclosures" && await this.collection("animals").findOne({ enclosureId: id }, options)) || (entity === "employees" && await this.collection("checkups").findOne({ employeeId: id }, options))) throw new HttpError(409, "This record is still referenced. Remove or reassign its related records first.");
      await this.collection(entity).deleteOne({ _id: id }, options);
      if (entity === "animals") {
        await this.collection("checkups").deleteMany({ animalId: id }, options);
        await this.collection("animals").updateMany({ parentId: id }, { $set: { parentId: null } }, options);
      }
    });
  }
}
