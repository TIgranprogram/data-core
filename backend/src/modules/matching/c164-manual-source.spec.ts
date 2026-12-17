import { Types } from 'mongoose';
import { MatchingService } from './matching.service';
describe('C164: ручной источник не запускает auto design через none/bulk',()=>{
 const orderId=new Types.ObjectId(),lineId=new Types.ObjectId();
 const run=async(manualPicked:boolean,manualSibling:boolean)=>{
  const row={_id:lineId,orderId,title:'Строка',...(manualPicked?{matchingMode:'manual'}:{})};
  const collection={find:jest.fn((q:any)=>({toArray:async()=>q.matchingMode?(manualSibling?[{orderId,matchingMode:'manual'}]:[]):[row]})),updateOne:jest.fn(async()=>({matchedCount:1}))};
  const design={autoFromOrderIfReady:jest.fn(async()=>({}))};const audit={log:jest.fn(async()=>({}))};
  const session = { withTransaction: async (write: () => Promise<unknown>) => write(), endSession: async () => undefined };
  const service=new MatchingService({db:{collection:()=>collection},startSession:async()=>session} as any,{} as any,audit as any,undefined,design as any);
  await service.none(String(lineId));return {design,collection};
 };
 it('none для manual строки сохраняет matching, проектирование0',async()=>{const {design,collection}=await run(true,false);expect(collection.updateOne).toHaveBeenCalled();expect(design.autoFromOrderIfReady).not.toHaveBeenCalled();});
 it('legacy строка в смешанном договоре с manual источником не запускает проектирование',async()=>{expect((await run(false,true)).design.autoFromOrderIfReady).not.toHaveBeenCalled();});
 it('автоназначение проверяет только живые ручные строки', async () => {
   const { design, collection } = await run(false, false);
   expect(collection.find).toHaveBeenCalledWith(
     { orderId: { $in: [orderId] }, matchingMode: 'manual', deletedAt: null, cancelledAt: null },
     { projection: { orderId: 1 } },
   );
   expect(design.autoFromOrderIfReady).toHaveBeenCalledWith(String(orderId), undefined);
 });
 it('C348: повтор транзакции заново проверяет версию перед подтверждением', async () => {
   const row = { _id: lineId, orderId, version: 0 };
   const collection = {
     find: jest.fn(() => ({ toArray: async () => [{ ...row }] })),
     countDocuments: jest.fn(async () => 1),
     updateOne: jest.fn(async () => ({ matchedCount: 1 })),
   };
   const session = {
     withTransaction: async (write: () => Promise<unknown>) => {
       await write();
       row.version += 1;
       collection.updateOne.mockClear();
       return write();
     },
     endSession: jest.fn(),
   };
   const audit = { log: jest.fn() };
   const connection = { db: { collection: () => collection }, startSession: async () => session };
   const service = new MatchingService(connection as never, {} as never, audit as never);
   await expect(service.confirm(String(lineId), String(new Types.ObjectId()), undefined, 0))
     .rejects.toMatchObject({ status: 409, response: { code: 'STALE' } });
   expect(collection.find).toHaveBeenCalledTimes(2);
   expect(collection.updateOne).not.toHaveBeenCalled();
   expect(audit.log).not.toHaveBeenCalled();
 });
});
