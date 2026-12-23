import { type Note, newNoteSchema } from "@app/contracts";
import { Body, Controller, Get, Inject, Post } from "@nestjs/common";
import { validate } from "../validate.ts";
import { NotesService } from "./notes.service.ts";

@Controller("notes")
export class NotesController {
  constructor(@Inject(NotesService) private readonly notes: NotesService) {}

  @Get()
  list(): Promise<Note[]> {
    return this.notes.list();
  }

  @Post()
  add(@Body() body: unknown): Promise<Note> {
    return this.notes.add(validate(newNoteSchema, body));
  }
}
