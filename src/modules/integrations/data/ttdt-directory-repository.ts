import * as ttdt from '../../../platform/ttdt/directory';
import type { ClassItem, ModuleItem } from '../../../types';

// Each read returns [] when the TTDT table is missing or unreadable, so the admin forms still open.

export async function selectClasses(): Promise<ClassItem[]> {
  const { data, error } = await ttdt.listClasses();
  if (error) {
    console.warn('listClasses:', error.message);
    return [];
  }
  return (data ?? []).map((row: { id: string; name: string; code?: string }) => ({ id: row.id, name: row.name ?? '', code: row.code }));
}

export async function selectModules(): Promise<ModuleItem[]> {
  const { data, error } = await ttdt.listModules();
  if (error) {
    console.warn('listModules:', error.message);
    return [];
  }
  return (data ?? []).map((row: { id: string; name: string; code?: string }) => ({ id: row.id, name: row.name ?? '', code: row.code }));
}

/** `course_modules` rows with their course name and module. */
export async function selectCourseModuleRows(): Promise<unknown[]> {
  const { data, error } = await ttdt.listCourseModulesWithCourse();
  if (error) {
    console.warn('listModulesWithCourses:', error.message);
    return [];
  }
  return (data ?? []) as unknown[];
}

/** `course_modules` rows of one course, with their module. */
export async function selectCourseModuleRowsOf(courseId: string): Promise<unknown[]> {
  const { data, error } = await ttdt.selectCourseModulesOfCourse(courseId);
  if (error) {
    console.warn('listModulesByOccupationId:', error.message);
    return [];
  }
  return (data ?? []) as unknown[];
}

export async function selectClassIdsOfStudent(studentId: string): Promise<string[]> {
  const { data, error } = await ttdt.selectEnrollmentClassIdsOfStudent(studentId);
  if (error) {
    console.warn('getClassIdsByStudentId:', error.message);
    return [];
  }
  return [...new Set((data ?? []).map((row: { class_id: string }) => row.class_id))];
}
