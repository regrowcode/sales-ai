// This file was auto-generated. Do not edit.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      campaign: {
        Row: {
          created_at: string
          enabled: boolean
          id: string
          market: string
          max_results: number
          name: string
          organization_id: string
          query: string
          sector: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          id?: string
          market: string
          max_results: number
          name: string
          organization_id: string
          query: string
          sector: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          id?: string
          market?: string
          max_results?: number
          name?: string
          organization_id?: string
          query?: string
          sector?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "campaign_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organization"
            referencedColumns: ["id"]
          },
        ]
      }
      draft: {
        Row: {
          body: string
          created_at: string
          id: string
          organization_id: string
          prospect_id: string
          provenance: string | null
          status: string
          updated_at: string
        }
        Insert: {
          body: string
          created_at?: string
          id?: string
          organization_id: string
          prospect_id: string
          provenance?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          organization_id?: string
          prospect_id?: string
          provenance?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "draft_organization_id_prospect_id_fkey"
            columns: ["organization_id", "prospect_id"]
            isOneToOne: false
            referencedRelation: "prospect"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      draft_evidence: {
        Row: {
          created_at: string
          draft_id: string
          evidence_id: string
          organization_id: string
          prospect_id: string
        }
        Insert: {
          created_at?: string
          draft_id: string
          evidence_id: string
          organization_id: string
          prospect_id: string
        }
        Update: {
          created_at?: string
          draft_id?: string
          evidence_id?: string
          organization_id?: string
          prospect_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "draft_evidence_organization_id_draft_id_prospect_id_fkey"
            columns: ["organization_id", "draft_id", "prospect_id"]
            isOneToOne: false
            referencedRelation: "draft"
            referencedColumns: ["organization_id", "id", "prospect_id"]
          },
          {
            foreignKeyName: "draft_evidence_organization_id_evidence_id_prospect_id_fkey"
            columns: ["organization_id", "evidence_id", "prospect_id"]
            isOneToOne: false
            referencedRelation: "evidence"
            referencedColumns: ["organization_id", "id", "prospect_id"]
          },
        ]
      }
      evidence: {
        Row: {
          confidence: number | null
          created_at: string
          excerpt: string | null
          hunter_run_id: string | null
          id: string
          observed_at: string
          organization_id: string
          prospect_id: string
          signal_kind: string
          source_url: string
        }
        Insert: {
          confidence?: number | null
          created_at?: string
          excerpt?: string | null
          hunter_run_id?: string | null
          id?: string
          observed_at: string
          organization_id: string
          prospect_id: string
          signal_kind: string
          source_url: string
        }
        Update: {
          confidence?: number | null
          created_at?: string
          excerpt?: string | null
          hunter_run_id?: string | null
          id?: string
          observed_at?: string
          organization_id?: string
          prospect_id?: string
          signal_kind?: string
          source_url?: string
        }
        Relationships: [
          {
            foreignKeyName: "evidence_organization_id_prospect_id_fkey"
            columns: ["organization_id", "prospect_id"]
            isOneToOne: false
            referencedRelation: "prospect"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
      organization: {
        Row: {
          created_at: string
          id: string
          name: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
      organization_member: {
        Row: {
          created_at: string
          organization_id: string
          role: string
          user_id: string
        }
        Insert: {
          created_at?: string
          organization_id: string
          role: string
          user_id: string
        }
        Update: {
          created_at?: string
          organization_id?: string
          role?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "organization_member_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organization"
            referencedColumns: ["id"]
          },
        ]
      }
      prospect: {
        Row: {
          campaign_id: string | null
          created_at: string
          id: string
          name: string
          normalized_domain: string
          organization_id: string
          score: number | null
          score_provenance: string | null
          score_reasons: Json | null
          status: string
          updated_at: string
          website: string | null
        }
        Insert: {
          campaign_id?: string | null
          created_at?: string
          id?: string
          name: string
          normalized_domain: string
          organization_id: string
          score?: number | null
          score_reasons?: Json | null
          status?: string
          updated_at?: string
          website?: string | null
        }
        Update: {
          campaign_id?: string | null
          created_at?: string
          id?: string
          name?: string
          normalized_domain?: string
          organization_id?: string
          score?: number | null
          score_reasons?: Json | null
          status?: string
          updated_at?: string
          website?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "prospect_organization_id_campaign_id_fkey"
            columns: ["organization_id", "campaign_id"]
            isOneToOne: false
            referencedRelation: "campaign"
            referencedColumns: ["organization_id", "id"]
          },
          {
            foreignKeyName: "prospect_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organization"
            referencedColumns: ["id"]
          },
        ]
      }
      run: {
        Row: {
          campaign_id: string
          cost_estimate: number | null
          created_at: string
          error_code: string | null
          finished_at: string | null
          id: string
          idempotency_key: string
          organization_id: string
          started_at: string | null
          status: string
          total_found: number | null
          total_scored: number | null
          updated_at: string
        }
        Insert: {
          campaign_id: string
          cost_estimate?: number | null
          created_at?: string
          error_code?: string | null
          finished_at?: string | null
          id?: string
          idempotency_key: string
          organization_id: string
          started_at?: string | null
          status?: string
          total_found?: number | null
          total_scored?: number | null
          updated_at?: string
        }
        Update: {
          campaign_id?: string
          cost_estimate?: number | null
          created_at?: string
          error_code?: string | null
          finished_at?: string | null
          id?: string
          idempotency_key?: string
          organization_id?: string
          started_at?: string | null
          status?: string
          total_found?: number | null
          total_scored?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "run_organization_id_campaign_id_fkey"
            columns: ["organization_id", "campaign_id"]
            isOneToOne: false
            referencedRelation: "campaign"
            referencedColumns: ["organization_id", "id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      create_draft: {
        Args: {
          p_body: string
          p_evidence_ids: string[]
          p_prospect_id: string
        }
        Returns: {
          body: string
          created_at: string
          id: string
          organization_id: string
          prospect_id: string
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "draft"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_run: {
        Args: { p_campaign_id: string; p_idempotency_key: string }
        Returns: {
          campaign_id: string
          cost_estimate: number | null
          created_at: string
          error_code: string | null
          finished_at: string | null
          id: string
          idempotency_key: string
          organization_id: string
          started_at: string | null
          status: string
          total_found: number | null
          total_scored: number | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "run"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      dearmor: { Args: { "": string }; Returns: string }
      gen_random_uuid: { Args: never; Returns: string }
      gen_salt: { Args: { "": string }; Returns: string }
      is_org_member: { Args: { p_org: string }; Returns: boolean }
      is_org_owner: { Args: { p_org: string }; Returns: boolean }
      pgp_armor_headers: {
        Args: { "": string }
        Returns: Record<string, unknown>[]
      }
      uuid_generate_v1: { Args: never; Returns: string }
      uuid_generate_v1mc: { Args: never; Returns: string }
      uuid_generate_v3: {
        Args: { name: string; namespace: string }
        Returns: string
      }
      uuid_generate_v4: { Args: never; Returns: string }
      uuid_generate_v5: {
        Args: { name: string; namespace: string }
        Returns: string
      }
      uuid_nil: { Args: never; Returns: string }
      uuid_ns_dns: { Args: never; Returns: string }
      uuid_ns_oid: { Args: never; Returns: string }
      uuid_ns_url: { Args: never; Returns: string }
      uuid_ns_x500: { Args: never; Returns: string }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalAmplify">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
