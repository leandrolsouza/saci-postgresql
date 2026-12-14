import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { BulkImport } from "../src/BulkImport";

vi.mock("@tauri-apps/api/core", () => ({isTauri:()=>true, invoke:vi.fn(), Channel:class {}}));

const preview = {id:"file",name:"items.csv",total:9000000,separator:59,windows:true,
  rows:[["name","ignore","id"],["item","skip","1"]]};
const scope = {tabId:8,connectionId:"session"};
const props = {
  relation:{schema:"public",name:"items",bulkColumns:["id","name"].map((name,i)=>({
    name,number:i+1,notNull:false,dataType:"text",
  }))},
  label:"shop",target:{database:"shop",host:"localhost",user:"qa",port:5432,tls:false},
  close:vi.fn(), run:vi.fn((_sql:string, execute: (s:typeof scope)=>Promise<any>)=>execute(scope)),
};
beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){ this.open=true; };
  vi.mocked(invoke).mockImplementation(async cmd=>cmd==="bulk_preview"?preview:undefined);
});
afterEach(()=>{cleanup();vi.clearAllMocks();});

test("maps headers, prevents duplicate destinations and exports the rejection report",async()=>{
  render(<BulkImport {...props}/>);
  fireEvent.click(screen.getByText("Choose file"));
  const select=await screen.findByLabelText("Destination column 2");
  const start=screen.getByText("Import in new SQL tab") as HTMLButtonElement;
  fireEvent.change(select,{target:{value:"name"}});
  expect(start.disabled).toBe(true);
  fireEvent.change(select,{target:{value:""}});
  fireEvent.click(screen.getByText("Create temporary table"));
  vi.mocked(invoke).mockResolvedValueOnce({id:"file",progress:{bytes:9000000,total:9000000,accepted:500,rejected:1},examples:["4 · invalid"]});
  fireEvent.click(start);
  await screen.findByText("4 · invalid");
  expect(props.run).toHaveBeenCalledWith('SELECT * FROM pg_temp."saci_import" LIMIT 100;',expect.any(Function));
  expect(invoke).toHaveBeenCalledWith("bulk_import",expect.objectContaining({...scope,options:{
    id:"file",schema:"public",table:"items",separator:59,windows:true,header:true,
    mapping:["name",null,"id"],temporary:"saci_import",confirmation:"shop",
  }}));
  fireEvent.click(screen.getByText("Save full report (TSV)"));
  expect(invoke).toHaveBeenCalledWith("bulk_report",{id:"file"});
});

test("cancels only the execution announced by the import session",async()=>{
  render(<BulkImport {...props}/>);
  fireEvent.click(screen.getByText("Choose file"));
  const start=await screen.findByText("Import in new SQL tab");
  vi.mocked(invoke).mockImplementationOnce(async (_,args:any)=>{
    args.started.onmessage("job");
    args.progress.onmessage({bytes:100,total:400,accepted:11,rejected:0});
    return new Promise(()=>{});
  });
  fireEvent.click(start);
  await waitFor(()=>expect(screen.getByRole("progressbar").getAttribute("value")).toBe("25"));
  fireEvent.click(screen.getByText("Cancel"));
  expect(invoke).toHaveBeenCalledWith("cancel_query",{tabId:8,executionId:"job"});
});

test("shows the worksheet and uses the same mapping and rejection report for XLSX",async()=>{
  vi.mocked(invoke).mockResolvedValueOnce({...preview,name:"items.xlsx",sheet:"Pedidos",
    rows:[["name",null,"id"],["João",null,"1"]]});
  render(<BulkImport {...props}/>);
  fireEvent.click(screen.getByText("Choose file"));
  await screen.findByText("First worksheet · Pedidos");
  expect(screen.queryByLabelText("Delimiter")).toBeNull();
  expect(screen.queryByLabelText("Encoding")).toBeNull();
  vi.mocked(invoke).mockResolvedValueOnce({id:"file",progress:{bytes:9000000,total:9000000,accepted:4500,rejected:1},examples:["4504 · #DIV/0!"]});
  fireEvent.click(screen.getByText("Import in new SQL tab"));
  await screen.findByText("4504 · #DIV/0!");
  expect(invoke).toHaveBeenCalledWith("bulk_import",expect.objectContaining({...scope,
    options:expect.objectContaining({id:"file",mapping:["name",null,"id"]})}));
  fireEvent.click(screen.getByText("Save full report (TSV)"));
  expect(invoke).toHaveBeenCalledWith("bulk_report",{id:"file"});
});
