import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi, onTestFinished } from "vitest";
import { MassPpvStudio } from "./MassPpvStudio";

afterEach(()=>vi.unstubAllGlobals());

it.each(["immediate","scheduled","blocked"])("submits directly with server checks (%s)", async mode=>{
  const calls: string[] = [];
  const mock=vi.fn(async (url:string, options:RequestInit)=>{
    calls.push(url);
    if (url.endsWith("/review")) {
      const body=JSON.parse(String(options.body));
      expect(body.include).toEqual(mode==="scheduled"?["smart:subscribers","custom:abc"]:["smart:subscribers"]);
      expect(body.exclude).toEqual([]);
      expect(body.name).toBe("test");
      expect(!!body.scheduled).toBe(mode==="scheduled");
      return Response.json({token:"demo",count:3,blocked:mode==="blocked"?"Paused":""});
    }
    if (url.includes("/confirm/")) return Response.json({uuid:"demo-receipt"});
    return Response.json({account:2,lists:[{id:"smart:42",name:"Followers",count:0},{id:"smart:subscribers",name:"Subscribers",count:3},{id:"custom:abc",name:"Test list"}],
      media:[{id:"demo.png",video:false}],blocked:"",warning:""});
  });
  vi.stubGlobal("fetch",mock);
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  expect(await screen.findByRole("button",{name:"Send Now"})).toBeDisabled();
  expect(screen.queryByText(/Send Broadcast Now/)).toBeNull();
  fireEvent.click(screen.getByRole("checkbox",{name:"Paid demo.png"}));
  expect(screen.queryByRole("checkbox",{name:"Followers"})).toBeNull();
  const subscribers=screen.getByRole("checkbox",{name:"Subscribers"});
  const custom=screen.getByRole("checkbox",{name:"Test list"});
  expect(subscribers).not.toBeChecked();
  expect(custom).not.toBeChecked();
  fireEvent.click(subscribers);
  fireEvent.click(custom);
  expect(screen.getByText(/2 lists selected/)).toBeInTheDocument();
  if(mode!=="scheduled") fireEvent.click(custom);
  expect(screen.queryByLabelText("Campaign name")).toBeNull();
  fireEvent.change(screen.getByLabelText("Message"),{target:{value:"test"}});
  fireEvent.change(screen.getByLabelText("Unlock price (USD)"),{target:{value:"9.99"}});
  fireEvent.click(screen.getByRole("button",{name:"Schedule for Later"}));
  expect(screen.getByRole("button",{name:"Schedule Broadcast"})).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:"Tomorrow at 8 PM"}));
  expect(screen.getByRole("button",{name:"Send Now"})).toBeDisabled();
  if(mode!=="scheduled") fireEvent.click(screen.getByRole("button",{name:"Close schedule"}));
  expect(calls.every(url=>!url.includes("/review"))).toBe(true);
  const button=screen.getByRole("button",{name:mode==="scheduled"?"Schedule Broadcast":"Send Now"});
  fireEvent.click(button);
  fireEvent.click(button);
  if(mode==="blocked") await screen.findAllByText("Paused");
  else await screen.findByText(/demo-receipt/);
  expect(calls.filter(url=>url.includes("/confirm/"))).toEqual(mode==="blocked"?[]:[
    "/api/v1/mass-ppv/confirm/demo?account=2&approval="+(mode==="scheduled"?"SCHEDULE":"SEND")
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
});


it("confirms only custom-list deletions and clears the deleted selection", async()=>{
  const mock=vi.fn(async (url:string)=>url.endsWith("/delete") ? Response.json({deleted:"abc"}) :
    Response.json({account:2,media:[],lists:[
      {id:"smart:subscribers",name:"Subscribers"},{id:"dynamic:xyz",name:"Dynamic"},{id:"custom:abc",name:"Test list"}
    ]}));
  vi.stubGlobal("fetch",mock);
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  const actions=await screen.findByRole("button",{name:"List actions for Test list"});
  const dialog = document.querySelector<HTMLDialogElement>("dialog[aria-labelledby='delete-list-title']")!;
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  expect(screen.getAllByRole("button",{name:/List actions for/})).toHaveLength(1);
  expect(screen.getAllByRole("heading",{name:"Custom Lists"})).toHaveLength(1);
  fireEvent.click(screen.getByRole("checkbox",{name:"Test list"}));
  fireEvent.click(actions);
  expect(screen.queryByText("Edit List")).toBeNull();
  fireEvent.click(screen.getByText("Delete List"));
  fireEvent.click(screen.getByRole("button",{name:"Cancel"}));
  expect(mock).toHaveBeenCalledTimes(1);
  fireEvent.click(actions);
  expect(screen.queryByText("Edit List")).toBeNull();
  fireEvent.click(screen.getByText("Delete List"));
  fireEvent.click(screen.getByRole("button",{name:"Delete list"}));
  await screen.findByText(/Deleted custom list/);
  expect(screen.queryByRole("heading",{name:"Custom Lists"})).toBeNull();
  expect(mock.mock.calls[1]?.[0]).toBe("/api/v1/mass-ppv/custom-lists/abc/delete");
  expect(screen.queryByLabelText("Test list")).toBeNull();
  expect(screen.getByLabelText("Subscribers")).toBeInTheDocument();
  expect(screen.getByText(/0 lists selected/)).toBeInTheDocument();
});

it.each([false,true])("keeps paid files out of free broadcasts (attachment %s)", async attach=>{
  const mock=vi.fn(async (url:string, options:RequestInit)=>{
    if (url.endsWith("/review")) {
      const body=JSON.parse(String(options.body));
      expect(body).toMatchObject({mode:"free",text:"Hello",include:["smart:subscribers"],freeMedia:attach?["free.mp4"]:[]});
      for (const field of ["price","teaser","paid"]) expect(body).not.toHaveProperty(field);
      return Response.json({token:"free-token",count:3,blocked:""});
    }
    if (url.includes("/confirm/")) return Response.json({uuid:"free-receipt"});
    return Response.json({account:2,lists:[{id:"smart:subscribers",name:"Subscribers",count:3}],
      media:[{id:"paid.png",video:false}],freeMedia:[{id:"free.mp4",video:true}],blocked:"",warning:""});
  });
  vi.stubGlobal("fetch",mock);
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  fireEvent.click(await screen.findByRole("checkbox",{name:"Paid paid.png"}));
  fireEvent.click(screen.getByLabelText("Subscribers"));
  fireEvent.change(screen.getByLabelText("Message"),{target:{value:"Hello"}});
  fireEvent.change(screen.getByLabelText("Unlock price (USD)"),{target:{value:"8.99"}});
  fireEvent.click(screen.getByRole("button",{name:"Free Message"}));
  expect(screen.queryByLabelText("Unlock price (USD)")).toBeNull();
  expect(screen.queryByLabelText("Paid paid.png")).toBeNull();
  expect(screen.getByLabelText("Subscribers")).toBeChecked();
  if (attach) fireEvent.click(screen.getByLabelText("Attach free.mp4"));
  fireEvent.click(screen.getByRole("button",{name:"Send Now"}));
  await screen.findByText(/free-receipt/);
});

it("shows free broadcasts and filters paid revenue out of free analytics",async()=>{
  vi.stubGlobal("fetch",async (url:string)=>Response.json(url.includes("/history")?
    {pending:[],items:[
      {uuid:"a",name:"Hello",status:"SENT",files:[],recipientCount:10,viewCount:4},
      {uuid:"b",name:"Premium",status:"SENT",files:[],price:600,recipientCount:4,purchaseCount:1}
    ]}:{account:2,lists:[],media:[],freeMedia:[]}));
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  await screen.findByLabelText("Message");
  fireEvent.click(screen.getByRole("button",{name:"Analytics"}));
  const type=await screen.findByRole("combobox",{name:"Broadcast type"});
  expect(screen.getByText("25.0%")).toBeInTheDocument();
  fireEvent.change(type,{target:{value:"free"}});
  expect(screen.getByText("40.0%")).toBeInTheDocument();
  expect(screen.queryByText("Premium")).toBeNull();
  expect(screen.queryByText("Revenue")).toBeNull();
});

it("allows drafting without an audience during an outage",async()=>{
  vi.stubGlobal("fetch",async (url:string)=>url.includes("/library")?
    Response.json({account:2,folder:url,media:[]}):Response.json({detail:"Timed out"},{status:502}));
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button",{name:"Free Message"}));
  fireEvent.change(screen.getByLabelText("Message"),{target:{value:"Hello"}});
  expect(screen.getByText(/Draft only/)).toBeInTheDocument();
  expect(screen.getByRole("button",{name:"Send Now"})).toBeDisabled();
});

it("searches selected fans, saves permanent exclusions and sends only to remaining fans",async()=>{
  const fans=["First","Second","Third"].map((displayName,i)=>({displayName,handle:"fan"+i,uuid:String(i)}));
  const mock=vi.fn(async (url:string, options:RequestInit)=>{
    if(url.endsWith("/recipients")) return Response.json(fans);
    if(url.endsWith("/always-exclude")) return Response.json([fans[1]]);
    if(url.endsWith("/review")){
      expect(JSON.parse(String(options.body))).toMatchObject({skip:["0"],expectedAlways:["1"]});
      return Response.json({token:"test",count:1,blocked:""});
    }
    if(url.includes("/confirm/")) return Response.json({uuid:"example-receipt"});
    return Response.json({account:2,lists:[{id:"smart:subscribers",name:"Subscribers"}],always:[],media:[],freeMedia:[]});
  });
  vi.stubGlobal("fetch",mock);
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button",{name:"Free Message"}));
  fireEvent.click(screen.getByLabelText("Subscribers"));
  await screen.findByText(/3 unique/);
  const search=screen.getByLabelText("Search fans");
  fireEvent.change(search,{target:{value:"@fan0"}});
  fireEvent.click(screen.getByRole("button",{name:"This broadcast only"}));
  fireEvent.change(search,{target:{value:"Second"}});
  fireEvent.click(screen.getByRole("button",{name:"Always exclude"}));
  await screen.findByText(/2 excluded/);
  fireEvent.change(screen.getByLabelText("Message"),{target:{value:"Hello"}});
  fireEvent.click(screen.getByRole("button",{name:"Send Now"}));
  await screen.findByText(/example-receipt/);
  expect(screen.queryByLabelText("Remove exclusion for First")).toBeNull();
  expect(screen.getByLabelText("Remove exclusion for Second")).toBeInTheDocument();
});

it.each([true,false])("previews before saving an audience (dynamic %s)",async dynamic=>{
  const prototype = Object.getPrototypeOf(document.createElement("dialog"));
  const original = prototype.showModal;
  prototype.showModal = function(this:HTMLDialogElement){this.open=true;};
  onTestFinished(()=>{prototype.showModal=original;});
  const rules={group:"current",activity:"inactive",days:14,excludeTrials:false,spend:"any",dollars:0,ppvDays:0,joinedDays:0};
  const mock=vi.fn(async (url:string,options:RequestInit)=>{
    if(url.endsWith("/ask")) return Response.json({name:"Inactive 14",rules,clarification:""});
    if(url.endsWith("/preview")) return Response.json([{uuid:"abc",displayName:"Example",handle:"sample",
      neverChatted:JSON.parse(String(options.body)).rules.activity==="inactive"}]);
    if(url.endsWith("/save")){
      expect(JSON.parse(String(options.body))).toMatchObject({rules:{...rules,activity:dynamic?"inactive":"previous"},dynamic,name:"Ghosters",expected:["abc"]});
      return Response.json({id:dynamic?"rule:xyz":"custom:xyz",name:"Ghosters",count:1,rules:dynamic?rules:undefined});
    }
    return Response.json({account:2,lists:[],always:[],media:[],freeMedia:[]});
  });
  vi.stubGlobal("fetch",mock);
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button",{name:"Create Custom List"}));
  const input=screen.getByLabelText("Describe your audience");
  const submit=(value:string)=>{
    fireEvent.change(input,{target:{value}});
    fireEvent.keyDown(input,{key:"Enter"});
  };
  expect(document.querySelector(".mp-builder select,.mp-builder input")).toBeNull();
  submit("inactive for two weeks");
  await screen.findByText(/never replied/);
  expect(screen.queryByText("@sample")).toBeNull();
  expect(screen.queryByText("Create List")).toBeNull();
  expect(screen.queryByText(/Dynamic/)).toBeNull();
  submit(dynamic?"Yes":"No");
  await screen.findByText(dynamic?/including those who never replied$/:/chatted before/);
  expect(screen.queryByText(/Would you like a Static/)).toBeNull();
  fireEvent.click(screen.getByText("Preview Members"));
  await screen.findByText("@sample");
  fireEvent.click(screen.getByText("Create My List"));
  expect(screen.queryByText("Save List")).toBeNull();
  const type=dynamic?"Dynamic List":"Static List";
  fireEvent.click(screen.getByText(type));
  const field=screen.getByLabelText("List name");
  expect(field).toHaveValue(dynamic?"Inactive 14":"Previously active - quiet 14 days");
  fireEvent.change(field,{target:{value:"  "}});
  expect(screen.getByText("Save List")).toBeDisabled();
  fireEvent.change(field,{target:{value:"Ghosters"}});
  fireEvent.click(screen.getByText("Back"));
  fireEvent.click(screen.getByText("Back"));
  expect(screen.getByText("@sample")).toBeInTheDocument();
  expect(screen.getByText("inactive for two weeks")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Create My List"));
  fireEvent.click(screen.getByText(type));
  expect(screen.getByLabelText("List name")).toHaveValue("Ghosters");
  expect(mock.mock.calls.filter(([url])=>url.endsWith("/preview"))).toHaveLength(dynamic?1:2);
  expect(mock.mock.calls.some(([url])=>url.endsWith("/save"))).toBe(false);
  fireEvent.click(screen.getByText("Save List"));
  await screen.findByRole("checkbox",{name:"Ghosters"});
  expect(screen.getByText(dynamic?"Dynamic":"Static")).toHaveClass("mp-list-type");
  expect(mock.mock.calls.some(([url])=>url.includes("/confirm/"))).toBe(false);
});

it.each(["custom:abc","rule:abc","smart:subscribers"])("views and searches members without selecting %s",async id=>{
  const mock=vi.fn(async (url:string)=>url.endsWith("/recipients") ?
    Response.json([{uuid:"1",displayName:"Taylor",handle:"sea"}, {uuid:"2",displayName:"Jo",handle:"sky"}]) :
    Response.json({account:2,always:[],lists:[{id,name:"Example",count:2,rules:id.startsWith("rule:")?{}:undefined}],media:[]}));
  vi.stubGlobal("fetch",mock);
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  const count=await screen.findByRole("button",{name:"View members of Example"});
  const dialog=document.querySelector<HTMLDialogElement>("dialog.mp-members")!;
  dialog.showModal=()=>{dialog.open=true;};
  fireEvent.click(count);
  await screen.findByText("@sea");
  expect(screen.getByText("@sky")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Search list members"),{target:{value:"@SEA"}});
  expect(screen.queryByText("@sky")).toBeNull();
  expect(screen.getByRole("checkbox",{name:"Example"})).not.toBeChecked();
  expect(mock).toHaveBeenCalledTimes(2);
  expect(mock).toHaveBeenLastCalledWith("/api/v1/mass-ppv/recipients",
    expect.objectContaining({body:JSON.stringify({account:2,include:[id]})}));
});

it("shows saved criteria only under dynamic lists with the complete text on hover",async()=>{
  const rules={group:"current",activity:"never",days:14,excludeTrials:false,spend:"any",dollars:0,ppvDays:0,joinedDays:7};
  vi.stubGlobal("fetch",async()=>Response.json({account:2,media:[],lists:[
    {id:"rule:latest",name:"New subscribers",count:5,rules},
    {id:"custom:fixed",name:"Snapshot",count:27}
  ]}));
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  const criteria=await screen.findByText(/first subscribed in the past 7 days.*never replied/);
  expect(criteria).toHaveAttribute("title",criteria.textContent);
  expect(document.querySelectorAll(".mp-list-criteria")).toHaveLength(1);
});

it("displays a static date beneath the name and retains the full Fanvue identifier",async()=>{
  const name="2026-12-18 - Current Subscribers Who Previously Chatted";
  vi.stubGlobal("fetch",async()=>Response.json({account:2,media:[],lists:[{id:"custom:a",name,count:27}]}));
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  expect(await screen.findByText("Current Subscribers Who Previously Chatted")).toHaveClass("mp-list-name");
  expect(screen.getByText("Created on 2026-12-18")).toHaveClass("mp-list-criteria");
  expect(screen.getByRole("checkbox",{name})).not.toBeChecked();
});

it("opens dynamic list actions without selecting the audience",async()=>{
  vi.stubGlobal("fetch",async()=>Response.json({account:2,media:[],lists:[
    {id:"rule:test",name:"Quiet",count:3,rules:{group:"current",activity:"never"}}
  ]}));
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  const actions=await screen.findByRole("button",{name:"List actions for Quiet"});
  fireEvent.click(actions);
  expect(screen.getByText("Refresh List")).toBeInTheDocument();
  expect(screen.getByText("Delete List")).toHaveClass("mp-delete");
  fireEvent.keyDown(screen.getByText("Edit List"),{key:"Escape"});
  expect(actions).toHaveFocus();
  expect(screen.queryByText("Edit List")).toBeNull();
  fireEvent.click(actions);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByText("Refresh List")).toBeNull();
  expect(screen.getByLabelText("Quiet")).not.toBeChecked();
});

it("keeps the paid original selected when opening the editor and clears previews in free mode",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({account:2,lists:[],freeMedia:[],
    media:[{id:"paid.png",video:false},{id:"other.png",video:false}],blocked:"",warning:""})));
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  const paid=await screen.findByRole("checkbox",{name:"Paid paid.png"});
  const image=screen.getByRole("button",{name:"Create teaser for paid.png"});
  expect(screen.queryByText("Use as preview")).toBeNull();
  fireEvent.click(image);
  fireEvent.click(screen.getByText("Cancel"));
  expect(paid).not.toBeChecked();
  fireEvent.click(paid);
  fireEvent.click(image);
  expect(screen.getByText("Full Blur")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Cancel"));
  expect(paid).toBeChecked();
  fireEvent.click(screen.getByText("Choose a separate teaser"));
  fireEvent.click(screen.getByRole("button",{name:"Use as teaser other.png"}));
  expect(screen.getByAltText("Teaser visible before purchase")).toHaveAttribute("src",expect.stringContaining("other.png"));
  fireEvent.click(screen.getByText("Free Message"));
  fireEvent.click(screen.getByRole("button",{name:"Paid PPV"}));
  expect(screen.queryByLabelText("Remove teaser")).toBeNull();
});

it("keeps a separate teaser through bulk selection and clearing, excluding it from the price", async()=>{
  const media=["a.png","b.png","c.png","d.mp4","sample.png"].map(id=>({id,video:id.endsWith(".mp4")}));
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({account:2,lists:[],media,blocked:"",warning:""})));
  render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  fireEvent.click(await screen.findByLabelText("Paid a.png"));
  fireEvent.click(screen.getByText("Choose a separate teaser"));
  fireEvent.click(screen.getByLabelText("Use as teaser sample.png"));
  fireEvent.click(screen.getByText("Select all (4)"));
  expect(screen.getByText("4 paid files · 1 teaser")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Clear selection"));
  expect(screen.getByText("0 paid files · 1 teaser")).toBeInTheDocument();
  expect(screen.getByText("Send Now")).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Remove teaser"));
  expect(screen.getByText("Select all (5)")).toBeInTheDocument();
});

it("places the teaser first and adds only Mass PPV Library items without clearing the draft",async()=>{
  const media=["other.png","original.png","sample.png"].map(id=>({id,video:false}));
  const prototype=Object.getPrototypeOf(document.createElement("dialog"));
  const original=prototype.showModal;
  prototype.showModal=function(this:HTMLDialogElement){this.open=true;};
  onTestFinished(()=>{prototype.showModal=original;});
  const mock=vi.fn(async(url:string)=>{
    const extra=["a.png","b.png","c.png"].map(id=>({id,video:false}));
    return Response.json({account:2,lists:[],media:url.endsWith("/library?mode=paid")?[...media,...extra]:media,blocked:"",warning:""});
  });
  vi.stubGlobal("fetch",mock);
  const {container}=render(<MemoryRouter><MassPpvStudio/></MemoryRouter>);
  fireEvent.click(await screen.findByLabelText("Paid original.png"));
  fireEvent.change(screen.getByLabelText("Message"),{target:{value:"draft"}});
  fireEvent.click(screen.getByText("Choose a separate teaser"));
  fireEvent.click(screen.getByLabelText("Use as teaser sample.png"));
  expect(container.querySelector('input[type=file]')).toBeNull();
  fireEvent.click(screen.getByText("Add paid media"));
  fireEvent.click(await screen.findByLabelText("Select a.png"));
  fireEvent.click(screen.getByText("Cancel"));
  expect(screen.getByText("1 paid file · 1 teaser")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Add paid media"));
  await screen.findByRole("dialog",{name:"Mass PPV Library"});
  expect(screen.queryByLabelText("Select original.png")).toBeNull();
  expect(screen.queryByLabelText("Select sample.png")).toBeNull();
  for (const id of ["a.png","b.png","c.png"]) fireEvent.click(screen.getByLabelText("Select "+id));
  fireEvent.click(screen.getByText("Add selected (3)"));
  expect(mock.mock.calls.some(([url])=>url.includes("/upload"))).toBe(false);
  await screen.findByText("4 paid files · 1 teaser");
  const grid=container.querySelector(".mp-campaign-grid")!;
  expect(grid.firstElementChild).toHaveClass("mp-teaser");
  expect(Array.from(grid.querySelectorAll("input"),i=>i.getAttribute("aria-label"))).toEqual(
    ["Paid original.png","Paid a.png","Paid b.png","Paid c.png","Paid other.png"]);
  expect(screen.getByLabelText("Message")).toHaveValue("draft");
});
